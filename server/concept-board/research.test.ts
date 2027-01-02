import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormatRow, ResearchRunRow, SourceRow } from "./store";

const formats: FormatRow[] = vi.hoisted(() => [
  { id: "fmt-review", brand: "b", slug: "fake-one-star-review", name: "Fake one-star review", description: "", status: "active", mergedInto: null, origin: "starter", createdAt: new Date(), updatedAt: new Date() },
  { id: "fmt-scene", brand: "b", slug: "wordless-scene", name: "Wordless scene", description: "", status: "active", mergedInto: null, origin: "starter", createdAt: new Date(), updatedAt: new Date() },
]);

const store = vi.hoisted(() => ({
  approvedSources: vi.fn(),
  finishResearchRun: vi.fn(async () => undefined),
  heartbeatResearchRun: vi.fn(async () => undefined),
  insertFormats: vi.fn(async (rows: unknown[]) => rows.map((row, index) => ({ ...(row as object), id: `fmt-new-${index}` }))),
  insertResearchRecords: vi.fn(async (rows: unknown[]) => rows.length),
  listResearchRecords: vi.fn(async () => []),
  normaliseDomain: (raw: string) => String(raw || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0],
  upsertSource: vi.fn(async (values: Record<string, unknown>) => ({ id: "src-x", ...values })),
}));

vi.mock("./store", () => store);
vi.mock("./formats", () => ({
  ensureFormats: vi.fn(async () => formats),
  formatsWithHitRates: vi.fn(async () => formats.map((row) => ({ ...row, hitRate: { blendedRate: null, ownMade: 0, ownHits: 0 }, points: 15 }))),
  formatMenuMarkdown: () => "- fake-one-star-review: Fake one-star review",
  matchFormat: (rows: FormatRow[], raw: string) => rows.find((row) => row.slug === String(raw || "").toLowerCase().replace(/[^a-z0-9]+/g, "-")) ?? null,
}));

import { buildAllowlist, processResearchRun, scrubNote, scrubResearchOutput, scrubSubject, ResearchGateError } from "./research";

function source(over: Partial<SourceRow>): SourceRow {
  return {
    id: "s1", brand: "b", kind: "competitor", domain: "approved-store.com", label: "", reason: "",
    status: "approved", addedBy: "operator", decidedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
    ...over,
  };
}

const run: ResearchRunRow = {
  id: "run1", brand: "b", kind: "competitor", sourceIds: [], status: "running", summary: "", observed: 0, searches: 0,
  costUsd: null, error: "", attempts: 1, startedAt: new Date(), heartbeatAt: null, finishedAt: null, createdAt: new Date(), updatedAt: new Date(),
};

beforeEach(() => {
  store.finishResearchRun.mockClear();
  store.insertResearchRecords.mockClear();
  store.insertFormats.mockClear();
});

describe("research approval gate", () => {
  it("the allowlist is built from approved rows only; proposed and removed never enter it", () => {
    const { domains, tool } = buildAllowlist([
      source({ id: "a", domain: "https://www.Approved-Store.com/collections/best-sellers", status: "approved" }),
      source({ id: "p", domain: "proposed-store.com", status: "proposed" }),
      source({ id: "r", domain: "removed-store.com", status: "removed" }),
      source({ id: "a2", domain: "second-approved.com", status: "approved" }),
    ]);
    expect(domains).toEqual(["approved-store.com", "second-approved.com"]);
    expect(tool).toMatchObject({ type: "web_search_20250305", name: "web_search", allowed_domains: ["approved-store.com", "second-approved.com"] });
    expect(tool.allowed_domains).not.toContain("proposed-store.com");
    expect(tool.allowed_domains).not.toContain("removed-store.com");
  });

  it("refuses to run with nothing approved rather than searching the open web", () => {
    expect(() => buildAllowlist([source({ status: "proposed" })])).toThrow(ResearchGateError);
    expect(() => buildAllowlist([])).toThrow(/Approve at least one domain/);
  });

  it("the runner hands the model exactly the approved domains and nothing else", async () => {
    store.approvedSources.mockResolvedValue([source({ id: "a", domain: "approved-store.com" }), source({ id: "b", domain: "other-approved.com" })]);
    const execute = vi.fn(async (engine: { tools?: Array<{ allowed_domains?: string[] }> }) => {
      expect(engine.tools).toHaveLength(1);
      expect(engine.tools![0].allowed_domains).toEqual(["approved-store.com", "other-approved.com"]);
      return [{ observations: [{ format: "fake-one-star-review", subject: "dachshund on couch", hasWords: true, count: 4 }], summary: "Reviews dominate." }];
    });
    await processResearchRun(run, { run: execute as never, log: () => undefined });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.finishResearchRun).toHaveBeenCalledWith("run1", expect.objectContaining({ status: "done", observed: 4 }));
  });

  it("a run restricted to a subset only reaches that subset, and still only approved rows", async () => {
    store.approvedSources.mockResolvedValue([source({ id: "a", domain: "approved-store.com" }), source({ id: "b", domain: "other-approved.com" })]);
    const execute = vi.fn(async (engine: { tools?: Array<{ allowed_domains?: string[] }> }) => {
      expect(engine.tools![0].allowed_domains).toEqual(["other-approved.com"]);
      return [{ observations: [], summary: "" }];
    });
    await processResearchRun({ ...run, sourceIds: ["b", "proposed-id"] }, { run: execute as never, log: () => undefined });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("fails the run without calling the model when the lane has no approved source", async () => {
    store.approvedSources.mockResolvedValue([]);
    const execute = vi.fn();
    await processResearchRun(run, { run: execute as never, log: () => undefined });
    expect(execute).not.toHaveBeenCalled();
    expect(store.finishResearchRun).toHaveBeenCalledWith("run1", expect.objectContaining({ status: "failed", error: expect.stringContaining("Approve at least one domain") }));
  });
});

describe("research scrubber", () => {
  it("competitor output keeps patterns only: the slogan never survives, the note loses quoted sentences", () => {
    const records = scrubResearchOutput("competitor", [
      {
        format: "Fake one-star review",
        subject: "\"Grumpy\" dachshund on the couch at night",
        hasWords: true,
        count: 3,
        text: "Zero stars, would not recommend this couch",
        note: "Mostly single breed, muted palette. The text reads \"Zero stars, would not recommend\". Dark garments.",
        url: "https://competitor.com/products/zero-stars",
      },
    ], formats);
    expect(records).toHaveLength(2);
    const [formatRow, subjectRow] = records;
    expect(formatRow).toMatchObject({ kind: "format_observation", formatId: "fmt-review", text: "", url: null, count: 3, hasWords: true });
    expect(formatRow.subject).toBe("Grumpy dachshund on the");
    expect(formatRow.note).toBe("Mostly single breed, muted palette. Dark garments.");
    expect(subjectRow).toMatchObject({ kind: "subject_observation", text: "", url: null });
    expect(JSON.stringify(records)).not.toMatch(/Zero stars|would not recommend|zero-stars/);
  });

  it("an unknown format becomes a proposal; junk with neither format nor name is dropped", () => {
    const records = scrubResearchOutput("market", [
      { format: "Pet horoscope", newFormatDescription: "Star-sign style reading of the pet. Caption says \"Leo\".", subject: "cat", count: 2 },
      { format: "", subject: "nothing" },
    ], formats);
    expect(records.filter((row) => row.kind === "format_observation")).toHaveLength(1);
    expect(records[0].proposedFormat).toEqual({ name: "Pet horoscope", description: "Star-sign style reading of the pet." });
  });

  it("buyer language keeps the saying and its URL", () => {
    const records = scrubResearchOutput("buyer_language", [
      { kind: "saying", text: "She's not spoiled, she's loved.", url: "https://forum.example/thread/1" },
      { kind: "story", text: "", url: "https://forum.example/thread/2" },
    ], formats);
    expect(records).toEqual([
      expect.objectContaining({ kind: "saying", text: "She's not spoiled, she's loved.", url: "https://forum.example/thread/1", formatId: null }),
    ]);
  });

  it("helpers", () => {
    expect(scrubSubject("  “Tiny” tyrant: cat on a keyboard, 3am ")).toBe("Tiny tyrant cat on");
    expect(scrubNote("Bold outlines; the caption says hello. Cream shirts.")).toBe("Bold outlines; Cream shirts.");
  });
});
