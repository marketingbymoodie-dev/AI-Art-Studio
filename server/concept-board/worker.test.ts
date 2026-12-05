import { describe, expect, it, vi } from "vitest";
import type { ConceptBoardBrief } from "@shared/conceptBoard";
import { boardRenderer, resolveBoardRender } from "./config";
import { processFeedbackLine, processSend, type FeedbackDeps, type SendDeps } from "./worker";
import type { ConceptRow, FeedbackRow } from "./store";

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
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function fakeDeps(over: Partial<FeedbackDeps> = {}) {
  let next = 500;
  const inserted: unknown[] = [];
  const finished: unknown[] = [];
  const renderer = { id: "concept-board:gpt-image-2", provider: "openai" as const, model: "gpt-image-2", quality: "low" as const, pricing: { textInPerM: 5, imageInPerM: 8, outputPerM: 30 } };
  const deps: FeedbackDeps = {
    resolveRenderer: vi.fn(async () => renderer),
    writeBriefs: vi.fn(async (input) => ({
      family: "Bone Duty",
      briefs: Array.from({ length: input.count }, (_, index) => ({ ...brief, title: `Brief ${index + 1}`, tags: ["theme:bed"] })),
      costUsd: 0.004,
      model: "claude",
    })),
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
    store: {
      saveStyleTraits: vi.fn(async () => undefined),
      conceptsByNumber: vi.fn(async (_brand, numbers: number[]) => numbers.filter((n) => n === 107).map((n) => concept({ number: n }))),
      listFamilies: vi.fn(async () => [{ id: "fam1", brand: "petstage.myshopify.com", name: "Bone Duty", feedbackId: null, createdAt: new Date() }]),
      createFamily: vi.fn(async (brand, name) => ({ id: "fam-new", brand, name, feedbackId: null, createdAt: new Date() })),
      allocateNumber: vi.fn(async () => next++),
      insertConcept: vi.fn(async (values) => {
        inserted.push(values);
        return concept({ id: `c${values.number}`, number: values.number });
      }),
      appendProduced: vi.fn(async () => undefined),
      feedbackCancelRequested: vi.fn(async () => false),
      finishFeedback: vi.fn(async (_id, outcome) => {
        finished.push(outcome);
      }),
    },
    log: () => undefined,
    ...over,
  };
  return { deps, inserted, finished };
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
