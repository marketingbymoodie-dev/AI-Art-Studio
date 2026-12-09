import { describe, expect, it, vi } from "vitest";
import type { ConceptBoardBrief } from "@shared/conceptBoard";
import { boardRenderer, resolveBoardRender } from "./config";
import { CRAFT_RETRIES, processFeedbackLine, processSend, type FeedbackDeps, type SendDeps } from "./worker";
import { buildWriterSystem, buildWriterUser } from "./writer";
import type { ConceptRow, FeedbackRow } from "./store";
import type { FormatView } from "./formats";

const reviewFormat: FormatView = {
  id: "fmt-review", brand: "petstage.myshopify.com", slug: "fake-one-star-review", name: "Fake one-star review", description: "",
  status: "active", mergedInto: null, origin: "starter", createdAt: new Date(), updatedAt: new Date(),
  hitRate: { formatId: "fmt-review", nicheHits: 12, nicheObserved: 40, nicheRate: 0.3, ownMade: 0, ownHits: 0, ownRate: null, approvalRate: null, approvalCount: 0, blendWeight: 0, blendedRate: 0.3 },
  points: 30,
};

const passCraft = { craft: { status: "pass" as const, readText: "", missing: [], extra: [], misspelled: [], fix: "", costUsd: 0.001 }, costUsd: 0.001 };
const failCraft = (read: string) => ({ craft: { status: "fail" as const, readText: read, missing: ["unravelling"], extra: [read.toLowerCase()], misspelled: [], fix: "", costUsd: 0.001 }, costUsd: 0.001 });

const brief: ConceptBoardBrief = {
  title: "Bed edge",
  concept: "The dog owns the bed; the person clings to the edge.",
  species: "dog",
  humor: "dry",
  look: "editorial-deadpan",
  exactWords: "",
  garment: "dark",
  aspect: "3:4",
};

function line(over: Partial<FeedbackRow>): FeedbackRow {
  return {
    id: "f1",
    brand: "petstage.myshopify.com",
    text: "ten more bed jokes",
    lever: "new",
    targets: [],
    requestedCount: 3,
    seedCandidateIds: [],
    referenceUrl: null,
    styleTraits: null,
    status: "running",
    cancelRequested: false,
    attempts: 1,
    error: "",
    producedNumbers: [],
    familyId: null,
    writerCostUsd: null,
    passesCostUsd: null,
    startedAt: new Date(),
    finishedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function concept(over: Partial<ConceptRow>): ConceptRow {
  return {
    id: "c107",
    brand: "petstage.myshopify.com",
    number: 107,
    familyId: "fam1",
    parentId: null,
    feedbackId: "f0",
    status: "approved",
    brief,
    tags: ["joke:territory"],
    artworkPath: "concept-board/petstage/c107.png",
    thumbPath: "concept-board/petstage/c107-thumb.webp",
    model: "gpt-image-2",
    quality: "low",
    size: "1024x1360",
    transparent: true,
    usage: null,
    costUsd: "0.012000",
    durationMs: 9000,
    viewedAt: null,
    sendStatus: "running",
    sendError: null,
    sendAttempts: 1,
    candidateId: null,
    sentAt: null,
    formatId: null,
    score: null,
    scoreBreakdown: null,
    scoreWhy: null,
    scoredAt: null,
    craft: null,
    saying: null,
    sayingRecordId: null,
    rights: null,
    dropReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function fakeDeps(over: Partial<FeedbackDeps> = {}) {
  let next = 500;
  const inserted: Array<Parameters<FeedbackDeps["store"]["insertConcept"]>[0]> = [];
  const finished: unknown[] = [];
  const scored: unknown[] = [];
  const renderer = { id: "concept-board:gpt-image-2", provider: "openai" as const, model: "gpt-image-2", quality: "low" as const, pricing: { textInPerM: 5, imageInPerM: 8, outputPerM: 30 } };
  const deps: FeedbackDeps = {
    resolveRenderer: vi.fn(async () => renderer),
    writeBriefs: vi.fn(async (input) => ({
      family: "Bone Duty",
      briefs: Array.from({ length: input.count }, (_, index) => ({ ...brief, title: `Brief ${index + 1}`, tags: ["theme:bed"], format: "fake-one-star-review" })),
      costUsd: 0.004,
      model: "claude",
    })),
    craftCheck: vi.fn(async () => passCraft),
    letterNote: vi.fn((words: string) => `Text reads exactly: "${words}".`),
    formatsForBrand: vi.fn(async () => [reviewFormat]),
    researchForBrand: vi.fn(async () => ({ markdown: "", sayings: [] })),
    scoreLine: vi.fn(async (input) => ({
      scored: input.concepts.map((row) => ({
        id: row.id, number: row.number, score: 72,
        breakdown: { format: 30, subject: 14, twoSeconds: 10, looks: 8, buyersSay: 5, clean: 5, storyPull: 5, tooClose: false },
        why: "Built on a format that sells.", saying: "none" as const, sayingRecordId: null, rights: { flag: false, reasons: [] },
      })),
      costUsd: 0.003,
    })),
    promptShapeFor: vi.fn(async () => "house" as const),
    renderThumbnail: vi.fn(async () => ({
      artworkPath: "concept-board/petstage/x.png",
      thumbPath: "concept-board/petstage/x-thumb.webp",
      size: "1024x1360",
      transparent: true,
      usage: null,
      costUsd: 0.011,
      durationMs: 5000,
      png: Buffer.from("png"),
    })),
    readArtwork: vi.fn(async () => Buffer.from([0x89, 0x50])),
    seedsForLine: vi.fn(async () => []),
    tasteMarkdown: vi.fn(async () => ""),
    styleTraitsFromUrl: vi.fn(async () => ({ text: "Palette: muted mustard and teal\nLine weight: thick ink", costUsd: 0.002 })),
    readStoredReference: vi.fn(async () => Buffer.from("stored-jpeg")),
    traitsFromImage: vi.fn(async () => ({ text: "Palette: ink black\nFinish: screen-print", costUsd: 0.003 })),
    removeStoredReference: vi.fn(async () => undefined),
    store: {
      saveStyleTraits: vi.fn(async () => undefined),
      conceptsByNumber: vi.fn(async (_brand, numbers: number[]) => numbers.filter((n) => n === 107).map((n) => concept({ number: n }))),
      conceptsById: vi.fn(async (_brand, ids: string[]) =>
        inserted.filter((row) => ids.includes(`c${row.number}`)).map((row) => concept({ id: `c${row.number}`, number: row.number, status: row.status ?? "working", formatId: row.formatId ?? null, craft: row.craft ?? null })),
      ),
      listConcepts: vi.fn(async () => [concept({ id: "c107", number: 107, status: "approved" })]),
      listFamilies: vi.fn(async () => [{ id: "fam1", brand: "petstage.myshopify.com", name: "Bone Duty", feedbackId: null, createdAt: new Date() }]),
      createFamily: vi.fn(async (brand, name) => ({ id: "fam-new", brand, name, feedbackId: null, createdAt: new Date() })),
      allocateNumber: vi.fn(async () => next++),
      insertConcept: vi.fn(async (values) => {
        inserted.push(values);
        return concept({ id: `c${values.number}`, number: values.number, status: values.status ?? "working" });
      }),
      insertFormats: vi.fn(async (rows) => rows.map((row, index) => ({ ...row, id: `fmt-new-${index}`, mergedInto: null, createdAt: new Date(), updatedAt: new Date() }))),
      appendProduced: vi.fn(async () => undefined),
      feedbackCancelRequested: vi.fn(async () => false),
      finishFeedback: vi.fn(async (_id, outcome) => {
        finished.push(outcome);
      }),
      saveConceptScore: vi.fn(async (id, value) => {
        scored.push({ id, ...value });
      }),
    },
    log: () => undefined,
    ...over,
  };
  return { deps, inserted, finished, scored };
}

describe("concept board feedback lane", () => {
  it("new: one writer call, one cheap render per brief, numbered and linked to the line", async () => {
    const { deps, inserted, finished } = fakeDeps();
    const result = await processFeedbackLine(line({ requestedCount: 3 }), deps);
    expect(deps.writeBriefs).toHaveBeenCalledTimes(1);
    expect(deps.renderThumbnail).toHaveBeenCalledTimes(3);
    expect(deps.store.createFamily).toHaveBeenCalledWith("petstage.myshopify.com", "Bone Duty", "f1");
    expect(result.produced).toEqual([500, 501, 502]);
    expect(inserted).toHaveLength(3);
    expect((inserted[0] as { feedbackId: string }).feedbackId).toBe("f1");
    expect(deps.store.appendProduced).toHaveBeenCalledTimes(3);
    expect(finished[0]).toMatchObject({ status: "done", error: "", writerCostUsd: 0.004 });
    // Nothing on the feedback lane calls the premium pipeline.
    expect(deps.readArtwork).not.toHaveBeenCalled();
    // Every brief is filed under the writer's format; every render is read once when it passes.
    expect(inserted.every((row) => row.formatId === "fmt-review" && row.status === "working")).toBe(true);
    expect(deps.craftCheck).toHaveBeenCalledTimes(3);
  });

  it("craft check: a lettering miss gets a respelled redo; after CRAFT_RETRIES it is dropped, numbered, and never scored", async () => {
    const { deps, inserted, finished, scored } = fakeDeps();
    (deps.writeBriefs as ReturnType<typeof vi.fn>).mockResolvedValue({
      family: "Loose Threads",
      briefs: [
        { ...brief, title: "Good", exactWords: "Unravelling", tags: [], format: "fake-one-star-review" },
        { ...brief, title: "Bad", exactWords: "Unravelling", tags: [], format: "fake-one-star-review" },
      ],
      costUsd: 0.004,
      model: "claude",
    });
    let reads = 0;
    (deps.craftCheck as ReturnType<typeof vi.fn>).mockImplementation(async (_png: Buffer, b: ConceptBoardBrief) => {
      if (b.title === "Good") return passCraft;
      reads += 1;
      return failCraft("Unraveling");
    });
    const result = await processFeedbackLine(line({ requestedCount: 2 }), deps);
    // Good: 1 render. Bad: 1 + CRAFT_RETRIES renders, each after a redo note.
    expect(deps.renderThumbnail).toHaveBeenCalledTimes(1 + 1 + CRAFT_RETRIES);
    expect(reads).toBe(1 + CRAFT_RETRIES);
    const redoCalls = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[0].letterNote);
    expect(redoCalls).toHaveLength(CRAFT_RETRIES);
    expect(redoCalls[0][0].letterNote).toContain("Unravelling");
    // Both got numbers; the bad one is dropped for spelling with the full cost of its attempts.
    expect(result.produced).toEqual([500, 501]);
    const bad = inserted.find((row) => row.brief.title === "Bad")!;
    expect(bad).toMatchObject({ status: "dropped", dropReason: "spelling" });
    expect(bad.craft).toMatchObject({ status: "fail", attempts: 1 + CRAFT_RETRIES, readText: "Unraveling" });
    expect(bad.costUsd).toBeCloseTo(0.011 * (1 + CRAFT_RETRIES));
    expect(inserted.find((row) => row.brief.title === "Good")).toMatchObject({ status: "working", dropReason: null });
    // The judge only ever saw the survivor.
    const scoreInput = (deps.scoreLine as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(scoreInput.concepts.map((row: ConceptRow) => row.number)).toEqual([500]);
    expect(scored).toHaveLength(1);
    expect(finished[0]).toMatchObject({ status: "done", error: "1 dropped for spelling" });
    // Passes spend = every lettering read + the judge call.
    expect((finished[0] as { passesCostUsd: number }).passesCostUsd).toBeCloseTo(0.001 * (2 + CRAFT_RETRIES) + 0.003);
  });

  it("score pass: one judge call per line, text only, stored per concept; a 'new:' format becomes a proposal", async () => {
    const { deps, inserted, scored } = fakeDeps();
    (deps.writeBriefs as ReturnType<typeof vi.fn>).mockResolvedValue({
      family: "Stars",
      briefs: [{ ...brief, title: "Horoscope", tags: [], format: "new:Pet horoscope" }],
      costUsd: 0.004,
      model: "claude",
    });
    await processFeedbackLine(line({ requestedCount: 1 }), deps);
    expect(deps.store.insertFormats).toHaveBeenCalledWith([expect.objectContaining({ slug: "pet-horoscope", name: "Pet horoscope", status: "proposed", origin: "board" })]);
    expect(inserted[0].formatId).toBe("fmt-new-0");
    expect(deps.scoreLine).toHaveBeenCalledTimes(1);
    const input = (deps.scoreLine as ReturnType<typeof vi.fn>).mock.calls[0][0];
    // Text only: no image bytes, no data URLs reach the judge.
    expect(JSON.stringify(input)).not.toMatch(/base64|data:image|\\u0089PNG/);
    expect(input.existing).toEqual([{ number: 107, title: "Bed edge", exactWords: "" }]);
    expect(scored[0]).toMatchObject({ id: "c500", score: 72, why: "Built on a format that sells." });
  });

  it("structured prompt shape reaches every render and turns the positive-only rule on for the writer", async () => {
    const { deps } = fakeDeps({ promptShapeFor: vi.fn(async () => "structured" as const) });
    await processFeedbackLine(line({ requestedCount: 2 }), deps);
    for (const call of (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls) expect(call[0].promptShape).toBe("structured");
    expect((deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0].positiveOnly).toBe(true);
    const { deps: house } = fakeDeps();
    await processFeedbackLine(line({ requestedCount: 1 }), house);
    expect((house.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls[0][0].promptShape).toBe("house");
    expect((house.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0].positiveOnly).toBe(false);
  });

  it("range: children of the target, same family, no new family", async () => {
    const { deps, inserted } = fakeDeps();
    await processFeedbackLine(line({ lever: "range", targets: [107], requestedCount: 2, text: "107, two more like it" }), deps);
    expect(deps.store.createFamily).not.toHaveBeenCalled();
    expect(inserted).toHaveLength(2);
    expect((inserted[0] as { parentId: string; familyId: string }).parentId).toBe("c107");
    expect((inserted[0] as { familyId: string }).familyId).toBe("fam1");
    const writerInput = (deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(writerInput.targets[0].number).toBe(107);
    expect(writerInput.lever).toBe("range");
  });

  it("edit: renders as an image edit of the target thumbnail", async () => {
    const { deps } = fakeDeps();
    await processFeedbackLine(line({ lever: "edit", targets: [107], requestedCount: 1, text: "remake 107 without the moons" }), deps);
    expect(deps.readArtwork).toHaveBeenCalledWith("concept-board/petstage/c107.png");
    const call = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.referencePng).toBeInstanceOf(Buffer);
    expect(call.editNote).toBe("remake 107 without the moons");
  });

  it("reference URL: traits text reaches the writer; no reference image reaches the writer or the renderer", async () => {
    const { deps } = fakeDeps();
    await processFeedbackLine(line({ requestedCount: 2, referenceUrl: "https://example.com/poster.png" }), deps);
    expect(deps.styleTraitsFromUrl).toHaveBeenCalledWith("https://example.com/poster.png");
    expect(deps.readStoredReference).not.toHaveBeenCalled();
    expect(deps.removeStoredReference).not.toHaveBeenCalled();
    expect(deps.store.saveStyleTraits).toHaveBeenCalledWith("f1", expect.stringContaining("Palette"));
    const writerInput = (deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(writerInput.styleTraits).toContain("Palette: muted mustard and teal");
    // Nothing image-like anywhere in the writer input.
    const serialised = JSON.stringify(writerInput);
    expect(serialised).not.toMatch(/base64|data:image|https:\/\/example\.com\/poster\.png/);
    // Every render is text-to-image: no referencePng, no edit note.
    for (const call of (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls) {
      expect(call[0].referencePng).toBeNull();
      expect(call[0].editNote).toBeNull();
    }
    expect(deps.readArtwork).not.toHaveBeenCalled();
  });

  it("new and range lines add the reference vision cost onto the writer cost", async () => {
    const fresh = fakeDeps();
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: "https://example.com/poster.png" }), fresh.deps);
    expect((fresh.finished[0] as { writerCostUsd: number }).writerCostUsd).toBeCloseTo(0.006, 5);
    const range = fakeDeps();
    await processFeedbackLine(line({ lever: "range", targets: [107], requestedCount: 1, text: "107, one more", referenceUrl: "https://example.com/poster.png" }), range.deps);
    expect((range.finished[0] as { writerCostUsd: number }).writerCostUsd).toBeCloseTo(0.006, 5);
  });

  const storedA = "concept-board/refs/11111111-1111-4111-8111-111111111111.jpg";
  const storedB = "concept-board/refs/22222222-2222-4222-8222-222222222222.jpg";

  it("stored references: each file is read, traits are joined, and the files are deleted", async () => {
    const { deps } = fakeDeps({
      readStoredReference: vi.fn()
        .mockResolvedValueOnce(Buffer.from("a"))
        .mockResolvedValueOnce(Buffer.from("b")),
      traitsFromImage: vi.fn()
        .mockResolvedValueOnce({ text: "Palette: mustard", costUsd: 0.002 })
        .mockResolvedValueOnce({ text: "Finish: risograph", costUsd: 0.002 }),
    });
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `library:${storedA}\nlibrary:${storedB}` }), deps);
    expect(deps.styleTraitsFromUrl).not.toHaveBeenCalled();
    expect(deps.readStoredReference).toHaveBeenNthCalledWith(1, storedA);
    expect(deps.readStoredReference).toHaveBeenNthCalledWith(2, storedB);
    const writerInput = (deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(writerInput.styleTraits).toBe("Palette: mustard\n\nFinish: risograph");
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedA);
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedB);
    expect(JSON.stringify(writerInput)).not.toMatch(/library:|storedA|base64/);
  });

  it("a URL and a stored file on the same line both contribute traits", async () => {
    const { deps } = fakeDeps();
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `https://example.com/poster.png\nlibrary:${storedA}` }), deps);
    expect(deps.styleTraitsFromUrl).toHaveBeenCalledTimes(1);
    expect(deps.styleTraitsFromUrl).toHaveBeenCalledWith("https://example.com/poster.png");
    expect(deps.readStoredReference).toHaveBeenCalledWith(storedA);
    const writerInput = (deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(writerInput.styleTraits).toContain("Palette: muted mustard and teal");
    expect(writerInput.styleTraits).toContain("Palette: ink black");
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedA);
  });

  it("deletes stored references when the line fails before the traits are saved", async () => {
    const { deps, finished } = fakeDeps({
      traitsFromImage: vi.fn(async () => { throw new Error("vision down"); }),
    });
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `library:${storedA}` }), deps);
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedA);
    expect(deps.writeBriefs).not.toHaveBeenCalled();
    expect(finished[0]).toMatchObject({ status: "failed", error: "vision down" });
  });

  it("deletes stored references when the line is cancelled", async () => {
    const { deps, finished } = fakeDeps();
    (deps.store.feedbackCancelRequested as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `library:${storedA}` }), deps);
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedA);
    expect(finished[0]).toMatchObject({ status: "cancelled" });
  });

  it("already-extracted traits are reused without fetching the URL again", async () => {
    const { deps } = fakeDeps();
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: "https://example.com/poster.png", styleTraits: "Palette: cached" }), deps);
    expect(deps.styleTraitsFromUrl).not.toHaveBeenCalled();
    expect((deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0].styleTraits).toBe("Palette: cached");
  });

  it("fails cleanly when the number is not on the board", async () => {
    const { deps, finished } = fakeDeps();
    await processFeedbackLine(line({ lever: "range", targets: [999], requestedCount: 5 }), deps);
    expect(deps.renderThumbnail).not.toHaveBeenCalled();
    expect(finished[0]).toMatchObject({ status: "failed", error: "Concept 999 is not on the board." });
  });

  it("stops after a cancel request and keeps what was made", async () => {
    const { deps, finished } = fakeDeps();
    let calls = 0;
    (deps.store.feedbackCancelRequested as ReturnType<typeof vi.fn>).mockImplementation(async () => ++calls > 2);
    const result = await processFeedbackLine(line({ requestedCount: 5 }), deps);
    expect(result.produced).toEqual([500, 501]);
    expect(finished[0]).toMatchObject({ status: "cancelled" });
  });

  it("refuses before any render when the key or model is missing, naming the variable", async () => {
    const { deps, finished } = fakeDeps({
      resolveRenderer: async () => boardRenderer(resolveBoardRender(null, { keyConfigured: false }), { keyConfigured: false }),
    });
    await processFeedbackLine(line({}), deps);
    expect(deps.renderThumbnail).not.toHaveBeenCalled();
    expect(finished[0]).toMatchObject({ status: "failed", error: expect.stringContaining("OPENAI_API_KEY_CONCEPT_BOARD") });
    expect(() => boardRenderer(resolveBoardRender(null, { keyConfigured: true }), { keyConfigured: true })).toThrow(/CONCEPT_BOARD_IMAGE_MODEL/);
  });

  const jpegA = Buffer.from([0xff, 0xd8, 0xff, 0x01]);
  const jpegB = Buffer.from([0xff, 0xd8, 0xff, 0x02]);

  it("a style-only upload is deleted once its traits are saved, before any thumbnail", async () => {
    const { deps } = fakeDeps();
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `library:${storedA}` }), deps);
    const removedAt = (deps.removeStoredReference as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const renderedAt = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(removedAt).toBeLessThan(renderedAt);
    expect((deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls[0][0].referenceImages).toBeUndefined();
    expect(deps.traitsFromImage).toHaveBeenCalled();
  });

  it("an own file with no kept part stays style-only", async () => {
    const { deps } = fakeDeps();
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `own::${storedA}` }), deps);
    expect(deps.traitsFromImage).toHaveBeenCalled();
    expect(deps.describeKeptParts).toBeUndefined();
    const call = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.referenceImages).toBeUndefined();
    expect(call.referencePng).toBeNull();
    const removedAt = (deps.removeStoredReference as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const renderedAt = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(removedAt).toBeLessThan(renderedAt);
  });

  it("closer mode describes only the kept parts, sends those JPEGs in writer order, and deletes them after the thumbnails", async () => {
    const { deps, finished } = fakeDeps({
      readStoredReference: vi.fn(async (path: string) => (path === storedA ? jpegA : jpegB)),
      describeKeptParts: vi.fn(async (_image: Buffer, parts: string[]) => ({
        text: parts.includes("pose")
          ? "Pose: the dog is sitting facing left."
          : "Layout: centred badge.\nLettering: tall condensed caps across the top.",
        costUsd: 0.004,
      })),
    });
    await processFeedbackLine(line({
      requestedCount: 2,
      text: "do this with a husky",
      referenceUrl: `own:layout,lettering:${storedA}\nown:pose:${storedB}`,
    }), deps);
    expect(deps.traitsFromImage).not.toHaveBeenCalled();
    expect(deps.styleTraitsFromUrl).not.toHaveBeenCalled();
    expect(deps.describeKeptParts).toHaveBeenCalledTimes(2);
    const writerInput = (deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(writerInput.keepBrief).toContain("layout and lettering from reference 1, pose from reference 2");
    expect(writerInput.keepBrief).toContain("Everything else follows the request text.");
    expect(writerInput.keepBrief).toContain("the dog is sitting");
    expect(writerInput.text).toBe("do this with a husky");
    expect(writerInput.styleTraits).toBeNull();
    expect(JSON.stringify(writerInput)).not.toMatch(/concept-board\/refs|base64/);
    const renders = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls;
    expect(renders).toHaveLength(2);
    for (const call of renders) {
      expect(call[0].referenceImages).toEqual([jpegA, jpegB]);
      expect(call[0].referenceNote).toContain("Image 1: keep its layout and lettering.");
      expect(call[0].referenceNote).toContain("Image 2: keep its pose.");
      expect(call[0].referencePng).toBeNull();
    }
    const firstRenderAt = renders[0][0] && (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const secondRenderAt = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.invocationCallOrder[1];
    const removedAt = (deps.removeStoredReference as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(firstRenderAt).toBeLessThan(removedAt);
    expect(secondRenderAt).toBeLessThan(removedAt);
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedA);
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedB);
    expect((finished[0] as { writerCostUsd: number }).writerCostUsd).toBeCloseTo(0.012, 5);
  });

  it("a non-own file on a closer line stays style-only and is not sent to the renderer", async () => {
    const { deps } = fakeDeps({
      readStoredReference: vi.fn(async (path: string) => (path === storedA ? jpegA : Buffer.from("style-jpeg"))),
      describeKeptParts: vi.fn(async () => ({ text: "Layout: centred badge.", costUsd: 0.001 })),
      traitsFromImage: vi.fn(async () => ({ text: "Palette: ink black", costUsd: 0.002 })),
    });
    await processFeedbackLine(line({
      requestedCount: 1,
      referenceUrl: `library:${storedB}\nown:layout:${storedA}`,
    }), deps);
    expect(deps.traitsFromImage).toHaveBeenCalledTimes(1);
    expect(deps.describeKeptParts).toHaveBeenCalledTimes(1);
    const writerInput = (deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(writerInput.styleTraits).toContain("Palette: ink black");
    expect(writerInput.keepBrief).toContain("layout from reference 1");
    expect(writerInput.keepBrief).not.toContain("ink black");
    const call = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.referenceImages).toEqual([jpegA]);
    const renderedAt = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const removedAt = (deps.removeStoredReference as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(renderedAt).toBeLessThan(removedAt);
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedA);
    expect(deps.removeStoredReference).toHaveBeenCalledWith(storedB);
  });

  it("deletes a closer line's files when rendering fails terminally, and when the line is cancelled before a thumbnail", async () => {
    const broken = fakeDeps({
      readStoredReference: vi.fn(async () => jpegA),
      describeKeptParts: vi.fn(async () => ({ text: "Pose: the dog is sitting.", costUsd: 0.001 })),
      renderThumbnail: vi.fn(async () => { throw new Error("credential missing"); }),
    });
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `own:pose:${storedA}` }), broken.deps);
    const renderedAt = (broken.deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const removedAt = (broken.deps.removeStoredReference as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(renderedAt).toBeLessThan(removedAt);
    expect(broken.deps.removeStoredReference).toHaveBeenCalledWith(storedA);
    expect(broken.finished[0]).toMatchObject({ status: "failed" });

    const cancelled = fakeDeps({
      readStoredReference: vi.fn(async () => jpegA),
      describeKeptParts: vi.fn(async () => ({ text: "Pose: the dog is sitting.", costUsd: 0.001 })),
    });
    (cancelled.deps.store.feedbackCancelRequested as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    await processFeedbackLine(line({ requestedCount: 1, referenceUrl: `own:pose:${storedA}` }), cancelled.deps);
    expect(cancelled.deps.renderThumbnail).not.toHaveBeenCalled();
    expect(cancelled.deps.removeStoredReference).toHaveBeenCalledWith(storedA);
    expect(cancelled.finished[0]).toMatchObject({ status: "cancelled" });
  });

  it("a closer retry reuses the saved description, re-reads the JPEG, and still deletes it after the thumbnail", async () => {
    const saved = [
      "KEEPING (the operator's own designs): pose from reference 1. Everything else follows the request text.",
      "Reference 1: keep pose.",
      "Pose: the dog is sitting.",
    ].join("\n");
    const { deps } = fakeDeps({ readStoredReference: vi.fn(async () => jpegA) });
    await processFeedbackLine(line({
      requestedCount: 1,
      text: "do this with a husky",
      referenceUrl: `own:pose:${storedA}`,
      styleTraits: saved,
    }), deps);
    expect(deps.describeKeptParts).toBeUndefined();
    expect(deps.traitsFromImage).not.toHaveBeenCalled();
    expect(deps.readStoredReference).toHaveBeenCalledWith(storedA);
    const writerInput = (deps.writeBriefs as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(writerInput.keepBrief).toContain("pose from reference 1");
    expect(writerInput.keepBrief).toContain("the dog is sitting");
    expect((deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.calls[0][0].referenceImages).toEqual([jpegA]);
    const renderedAt = (deps.renderThumbnail as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const removedAt = (deps.removeStoredReference as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(renderedAt).toBeLessThan(removedAt);
  });

  it("the writer is told to keep only the named parts when a keep brief is set, and stays style-only otherwise", () => {
    const keepBrief = "KEEPING (the operator's own designs): layout and lettering from reference 1. Everything else follows the request text.";
    const input = { lever: "new" as const, text: "do this with a husky", count: 1, targets: [], seeds: [], tasteMarkdown: "", keepBrief };
    const system = buildWriterSystem(input);
    expect(system).toContain("layout and lettering from reference 1, pose from reference 2");
    expect(system).not.toContain("STYLE TRAITS ONLY");
    const plain = buildWriterSystem({ ...input, keepBrief: null });
    expect(plain).toContain("STYLE TRAITS ONLY");
    expect(plain).not.toContain("reworking designs they own");
    const user = buildWriterUser(input);
    expect(user.startsWith("FEEDBACK: do this with a husky\n")).toBe(true);
    expect(user).toContain("layout and lettering from reference 1");
  });

  it("picker overrides env; env fills in when the picker is empty", () => {
    const env = { model: "gpt-image-2", quality: "medium", keyConfigured: true };
    expect(resolveBoardRender(null, env)).toMatchObject({ model: "gpt-image-2", quality: "medium", modelSource: "env", qualitySource: "env" });
    expect(resolveBoardRender({ model: "gpt-image-2.5-flare", quality: "low" }, env)).toMatchObject({ model: "gpt-image-2.5-flare", quality: "low", modelSource: "board", qualitySource: "board" });
    expect(resolveBoardRender({ model: "not-offered" }, env).model).toBe("gpt-image-2");
  });
});

describe("concept board send lane", () => {
  function sendDeps(premium: SendDeps["premiumRender"]) {
    const finished: unknown[] = [];
    const deps: SendDeps = {
      readArtwork: vi.fn(async () => Buffer.from([0x89, 0x50])),
      premiumRender: vi.fn(premium),
      store: { finishSend: vi.fn(async (_id, outcome) => { finished.push(outcome); }) },
      log: () => undefined,
    };
    return { deps, finished };
  }

  it("calls the premium path exactly once per ticked concept, with the thumbnail as reference", async () => {
    const { deps, finished } = sendDeps(async () => ({ candidateId: "cand-1" }));
    await processSend(concept({ id: "c107", number: 107 }), deps);
    await processSend(concept({ id: "c108", number: 108 }), deps);
    expect(deps.premiumRender).toHaveBeenCalledTimes(2);
    const call = (deps.premiumRender as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.shop).toBe("petstage.myshopify.com");
    expect(call.brief).toEqual(brief);
    expect(call.referencePng).toBeInstanceOf(Buffer);
    expect(finished).toEqual([{ candidateId: "cand-1" }, { candidateId: "cand-1" }]);
  });

  it("requeues while the studio lock is busy and fails after three attempts otherwise", async () => {
    const busy = sendDeps(async () => { throw new Error("A design is already generating. Wait for it to finish."); });
    expect((await processSend(concept({ sendAttempts: 3 }), busy.deps)).outcome).toBe("requeued");
    const broken = sendDeps(async () => { throw new Error("boom"); });
    expect((await processSend(concept({ sendAttempts: 1 }), broken.deps)).outcome).toBe("requeued");
    expect((await processSend(concept({ sendAttempts: 3 }), broken.deps)).outcome).toBe("failed");
  });
});
