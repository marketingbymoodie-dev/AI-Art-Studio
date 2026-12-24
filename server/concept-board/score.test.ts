import { describe, expect, it, vi } from "vitest";
import type { ConceptBoardBrief } from "@shared/conceptBoard";
import { assembleScores, fallbackReason, scoreConcepts, type ScoreInput } from "./score";
import type { ConceptRow } from "./store";
import type { FormatView } from "./formats";

const brief: ConceptBoardBrief = { title: "Bed edge", concept: "The dog owns the bed.", species: "dog", humor: "dry", look: "editorial-deadpan", exactWords: "Not today", garment: "dark", aspect: "3:4" };

function concept(over: Partial<ConceptRow>): ConceptRow {
  return {
    id: "c1", brand: "b", number: 1, familyId: "f", parentId: null, feedbackId: null, status: "working", brief, tags: [],
    artworkPath: "a.png", thumbPath: "a.webp", model: "m", quality: "low", size: null, transparent: null, usage: null, costUsd: null, durationMs: null,
    viewedAt: null, sendStatus: null, sendError: null, sendAttempts: 0, candidateId: null, sentAt: null,
    formatId: "fmt-review", score: null, scoreBreakdown: null, scoreWhy: null, scoredAt: null,
    craft: { status: "pass", attempts: 1, readText: "", missing: [], extra: [], misspelled: [], fix: "", costUsd: null },
    saying: null, sayingRecordId: null, rights: null, dropReason: null, createdAt: new Date(), updatedAt: new Date(),
    ...over,
  };
}

const formats: FormatView[] = [{
  id: "fmt-review", brand: "b", slug: "fake-one-star-review", name: "Fake one-star review", description: "", status: "active", mergedInto: null, origin: "starter",
  createdAt: new Date(), updatedAt: new Date(),
  hitRate: { formatId: "fmt-review", nicheHits: 10, nicheObserved: 30, nicheRate: 0.3, ownMade: 0, ownHits: 0, ownRate: null, approvalRate: null, approvalCount: 0, blendWeight: 0, blendedRate: 0.3 },
  points: 30,
}];

const input: ScoreInput = {
  concepts: [concept({}), concept({ id: "c2", number: 2, formatId: null, brief: { ...brief, exactWords: "" } })],
  formats,
  sayings: [{ id: "say-1", text: "Not today." }],
  existing: [],
};

describe("score assembly", () => {
  it("deterministic parts + judged parts; a real saying earns ten; an unknown format stays neutral", () => {
    const scored = assembleScores(input, [
      { number: 1, subject: 16, twoSeconds: 12, looks: 11, storyPull: 0, saying: "real", sayingIndex: 1, rightsFlag: false, rightsReasons: [], tooClose: false, reason: "Owners say this every morning and the dog carries the joke." },
      { number: 2, subject: 10, twoSeconds: 8, looks: 9, storyPull: 6, saying: "none", sayingIndex: null, rightsFlag: true, rightsReasons: ["real brand logo"], tooClose: false, reason: "3 of top 30" },
    ]);
    expect(scored[0]).toMatchObject({ number: 1, score: 30 + 16 + 12 + 11 + 10 + 10, sayingRecordId: "say-1", saying: "real" });
    expect(scored[0].why).toBe("Owners say this every morning and the dog carries the joke.");
    // #2: neutral format 15, story pull fills buyers-say, no words so clean is 10 on a pass; the number-laden reason is replaced.
    expect(scored[1]).toMatchObject({ number: 2, score: 15 + 10 + 8 + 9 + 6 + 10, rights: { flag: true, reasons: ["real brand logo"] } });
    expect(scored[1].why).not.toMatch(/\d/);
    expect(scored[1].why.split(/\s+/).length).toBeLessThanOrEqual(16);
  });

  it("too close to an existing design flags rights so it never makes Test these first", () => {
    const [row] = assembleScores(input, [
      { number: 1, subject: 20, twoSeconds: 15, looks: 15, storyPull: 0, saying: "stretch", sayingIndex: 1, rightsFlag: false, rightsReasons: [], tooClose: true, reason: "Fine." },
    ]);
    expect(row.rights).toEqual({ flag: true, reasons: ["too close to an existing design"] });
    expect(row.breakdown.buyersSay).toBe(5);
  });

  it("fallback reason is plain, short and number-free", () => {
    const why = fallbackReason({ format: 30, subject: 16, twoSeconds: 5, looks: 12, buyersSay: 0, clean: 10 }, "filler", true);
    expect(why).toBe("Has a joke format that already sells, an animal buyers already buy; held back by needs a second look.");
    expect(why).not.toMatch(/\d/);
  });

  it("one text-only call; a failed craft check zeroes clean print", async () => {
    const run = vi.fn(async () => [[
      { number: 1, subject: 10, twoSeconds: 10, looks: 10, storyPull: 0, saying: "none", sayingIndex: null, rightsFlag: false, rightsReasons: [], tooClose: false, reason: "Reads well." },
    ]]);
    const failed = concept({ craft: { status: "fail", attempts: 3, readText: "", missing: [], extra: [], misspelled: [], fix: "", costUsd: null } });
    const { scored } = await scoreConcepts({ ...input, concepts: [failed] }, run as never);
    expect(run).toHaveBeenCalledTimes(1);
    expect(typeof run.mock.calls[0][1]).toBe("string");
    expect(scored[0].breakdown.clean).toBe(0);
  });
});
