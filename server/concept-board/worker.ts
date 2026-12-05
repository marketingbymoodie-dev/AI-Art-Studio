/**
 * Concept Board background worker.
 * Lane 1: feedback lines, one at a time, appending a thumbnail after each render.
 * Lane 2: sends to Design Studio, one at a time — the only place the premium
 * pipeline is called. Approving / dud-ing never touches either lane.
 */
import { CONCEPT_BOARD_MAX_PER_LINE, type ConceptBoardBrief, type ConceptBoardLever } from "@shared/conceptBoard";
import type { ImageRenderer } from "../generation-providers";
import * as store from "./store";
import type { ConceptRow, FeedbackRow } from "./store";
import type { WriterInput, WriterOutput } from "./writer";
import type { CheapRenderResult } from "./render";

export const CONCEPT_BOARD_SWEEP_MS = 5_000;
export const CONCEPT_BOARD_HEARTBEAT_MS = 20_000;
export const CONCEPT_BOARD_STALE_MS = 10 * 60 * 1000;

export type FeedbackDeps = {
  resolveRenderer: (brand: string) => Promise<ImageRenderer>;
  writeBriefs: (input: WriterInput) => Promise<WriterOutput>;
  renderThumbnail: (args: {
    brand: string;
    brief: ConceptBoardBrief;
    renderer: ImageRenderer;
    referencePng?: Buffer | null;
    editNote?: string | null;
  }) => Promise<CheapRenderResult>;
  readArtwork: (path: string) => Promise<Buffer>;
  seedsForLine: (brand: string, seedCandidateIds: string[]) => Promise<WriterInput["seeds"]>;
  tasteMarkdown: (brand: string) => Promise<string>;
  /** Reference URL → plain-text style traits. Returns text only; the image never leaves this call. */
  styleTraitsFromUrl: (url: string) => Promise<{ text: string; costUsd: number | null }>;
  store: Pick<
    typeof store,
    | "conceptsByNumber"
    | "listFamilies"
    | "createFamily"
    | "allocateNumber"
    | "insertConcept"
    | "appendProduced"
    | "feedbackCancelRequested"
    | "finishFeedback"
    | "saveStyleTraits"
  >;
  log?: (message: string) => void;
};

export type SendDeps = {
  readArtwork: (path: string) => Promise<Buffer>;
  premiumRender: (args: { shop: string; brief: ConceptBoardBrief; referencePng: Buffer }) => Promise<{ candidateId: string }>;
  store: Pick<typeof store, "finishSend">;
  log?: (message: string) => void;
};

export class FeedbackCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "FeedbackCancelled";
  }
}

function lever(value: string): ConceptBoardLever {
  return value === "edit" || value === "range" ? value : "new";
}

/** Runs one claimed feedback line to completion. Each thumbnail is stored as soon as it renders. */
export async function processFeedbackLine(line: FeedbackRow, deps: FeedbackDeps): Promise<{ produced: number[] }> {
  const log = deps.log ?? ((message: string) => console.log(`[concept-board] ${message}`));
  const brand = line.brand;
  const produced: number[] = [];
  let writerCostUsd: number | null = null;
  try {
    const renderer = await deps.resolveRenderer(brand);
    const kind = lever(line.lever);
    const targetNumbers = Array.isArray(line.targets) ? line.targets : [];
    const targetRows = targetNumbers.length ? await deps.store.conceptsByNumber(brand, targetNumbers) : [];
    const missing = targetNumbers.filter((number) => !targetRows.some((row) => row.number === number));
    if (missing.length) throw new Error(`Concept ${missing.join(", ")} is not on the board.`);
    if (kind !== "new" && !targetRows.length) throw new Error("Name the concept number to work from.");
    const families = await deps.store.listFamilies(brand);
    const familyName = (id: string) => families.find((family) => family.id === id)?.name || "Untitled";
    const count = Math.min(CONCEPT_BOARD_MAX_PER_LINE, Math.max(1, line.requestedCount));

    const seeds = kind === "new" ? await deps.seedsForLine(brand, line.seedCandidateIds || []) : [];
    const tasteMarkdown = await deps.tasteMarkdown(brand).catch(() => "");

    // Reference URL: style traits only. The writer and renderer below only ever see `styleTraits` (a string).
    let styleTraits: string | null = line.styleTraits || null;
    if (line.referenceUrl && !styleTraits) {
      const traits = await deps.styleTraitsFromUrl(line.referenceUrl);
      styleTraits = traits.text;
      writerCostUsd = (writerCostUsd ?? 0) + (traits.costUsd ?? 0);
      await deps.store.saveStyleTraits(line.id, styleTraits);
    }

    // Edit: one rewritten brief per target, rendered as an image edit of that thumbnail.
    // Range / new: a batch of briefs, each a fresh render.
    const jobs: Array<{ brief: ConceptBoardBrief; tags: string[]; parent: ConceptRow | null; familyId: string; editNote: string | null }> = [];
    if (kind === "edit") {
      for (const target of targetRows.sort((a, b) => a.number - b.number)) {
        const written = await deps.writeBriefs({
          lever: "edit",
          text: line.text,
          count: 1,
          targets: [{ number: target.number, brief: target.brief, tags: target.tags || [], familyName: familyName(target.familyId) }],
          seeds: [],
          tasteMarkdown,
          styleTraits,
        });
        writerCostUsd = (writerCostUsd ?? 0) + (written.costUsd ?? 0);
        const brief = written.briefs[0];
        if (!brief) throw new Error("The writer returned no brief.");
        jobs.push({ brief: stripTags(brief), tags: brief.tags, parent: target, familyId: target.familyId, editNote: line.text });
      }
    } else {
      const written = await deps.writeBriefs({
        lever: kind,
        text: line.text,
        count,
        targets: targetRows.map((target) => ({ number: target.number, brief: target.brief, tags: target.tags || [], familyName: familyName(target.familyId) })),
        seeds,
        tasteMarkdown,
        styleTraits,
      });
      writerCostUsd = written.costUsd;
      const parent = kind === "range" ? targetRows[0] : null;
      const familyId = parent ? parent.familyId : (await deps.store.createFamily(brand, written.family || "Untitled", line.id)).id;
      for (const brief of written.briefs.slice(0, count)) {
        jobs.push({ brief: stripTags(brief), tags: brief.tags, parent, familyId, editNote: null });
      }
    }
    if (!jobs.length) throw new Error("The writer returned no briefs.");

    let failures = 0;
    let lastError = "";
    for (const job of jobs) {
      if (await deps.store.feedbackCancelRequested(line.id)) throw new FeedbackCancelled();
      try {
        const referencePng = job.editNote && job.parent ? await deps.readArtwork(job.parent.artworkPath) : null;
        const rendered = await deps.renderThumbnail({ brand, brief: job.brief, renderer, referencePng, editNote: job.editNote });
        const number = await deps.store.allocateNumber(brand);
        await deps.store.insertConcept({
          brand,
          number,
          familyId: job.familyId,
          parentId: job.parent?.id ?? null,
          feedbackId: line.id,
          brief: job.brief,
          tags: job.tags,
          artworkPath: rendered.artworkPath,
          thumbPath: rendered.thumbPath,
          model: renderer.model,
          quality: renderer.quality,
          size: rendered.size,
          transparent: rendered.transparent,
          usage: rendered.usage,
          costUsd: rendered.costUsd,
          durationMs: rendered.durationMs,
        });
        await deps.store.appendProduced(line.id, number, job.familyId);
        produced.push(number);
        log(`#${number} ${renderer.model}/${renderer.quality} ${rendered.costUsd != null ? `$${rendered.costUsd.toFixed(4)}` : "cost unknown"} ${rendered.durationMs}ms`);
      } catch (err) {
        failures += 1;
        lastError = err instanceof Error ? err.message : String(err);
        log(`render failed on "${line.text.slice(0, 60)}": ${lastError}`);
        // A config / credential problem fails every render; stop after the first.
        if (/not set|No model|credential|PROVIDER_CREDENTIAL|auth/i.test(lastError) || failures >= 3) throw new Error(lastError);
      }
    }
    await deps.store.finishFeedback(line.id, {
      status: "done",
      error: failures ? `${failures} of ${jobs.length} thumbnails failed: ${lastError}` : "",
      writerCostUsd,
    });
    return { produced };
  } catch (err) {
    if (err instanceof FeedbackCancelled) {
      await deps.store.finishFeedback(line.id, { status: "cancelled", writerCostUsd });
      return { produced };
    }
    const message = err instanceof Error ? err.message : String(err);
    await deps.store.finishFeedback(line.id, { status: "failed", error: message, writerCostUsd });
    return { produced };
  }
}

function stripTags(brief: ConceptBoardBrief & { tags: string[] }): ConceptBoardBrief {
  const { tags: _tags, ...rest } = brief;
  return rest;
}

/** One approved thumbnail → one premium re-render → one pending Design Studio candidate. */
export async function processSend(concept: ConceptRow, deps: SendDeps): Promise<{ outcome: "sent" | "requeued" | "failed" }> {
  const log = deps.log ?? ((message: string) => console.log(`[concept-board] ${message}`));
  try {
    const referencePng = await deps.readArtwork(concept.artworkPath);
    const { candidateId } = await deps.premiumRender({ shop: concept.brand, brief: concept.brief, referencePng });
    await deps.store.finishSend(concept.id, { candidateId });
    log(`#${concept.number} sent to Design Studio as ${candidateId}`);
    return { outcome: "sent" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // The studio's per-shop lock is busy: try again on the next sweep.
    const busy = /already generating/i.test(message);
    const requeue = busy || concept.sendAttempts < 3;
    await deps.store.finishSend(concept.id, { error: message, requeue });
    log(`#${concept.number} send ${requeue ? "requeued" : "failed"}: ${message}`);
    return { outcome: requeue ? "requeued" : "failed" };
  }
}

// ── Process-level loop (real deps) ────────────────────────────────────────────

let started = false;
let feedbackBusy = false;
let sendBusy = false;
const runningFeedback = new Set<string>();
const runningSends = new Set<string>();

async function realFeedbackDeps(): Promise<FeedbackDeps> {
  const [{ readConceptBoardEnv, resolveBoardRender, boardRenderer }, { writeBriefs }, { renderCheapThumbnail }, { readLibraryObject }, { seedsForLine }, { approvedTasteMarkdown }, { styleTraitsFromUrl }] =
    await Promise.all([
      import("./config"),
      import("./writer"),
      import("./render"),
      import("../mockup-library-store"),
      import("./seeds"),
      import("./taste"),
      import("./reference"),
    ]);
  return {
    resolveRenderer: async (brand) => {
      const env = readConceptBoardEnv();
      return boardRenderer(resolveBoardRender(await store.readSettings(brand), env), env);
    },
    writeBriefs,
    renderThumbnail: renderCheapThumbnail,
    readArtwork: readLibraryObject,
    seedsForLine,
    tasteMarkdown: approvedTasteMarkdown,
    styleTraitsFromUrl,
    store,
  };
}

async function realSendDeps(): Promise<SendDeps> {
  const [{ createCandidateFromBoardConcept }, { readLibraryObject }] = await Promise.all([
    import("../catalogue-concept"),
    import("../mockup-library-store"),
  ]);
  return {
    readArtwork: readLibraryObject,
    premiumRender: ({ shop, brief, referencePng }) => createCandidateFromBoardConcept({ shop, brief, referencePng }),
    store,
  };
}

function heartbeat(fn: () => Promise<void>): () => void {
  const timer = setInterval(() => {
    void fn().catch((err) => console.warn("[concept-board] heartbeat was not stored:", (err as Error).message));
  }, CONCEPT_BOARD_HEARTBEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function pumpFeedback(): Promise<void> {
  if (feedbackBusy) return;
  feedbackBusy = true;
  try {
    for (;;) {
      const line = await store.claimNextFeedback();
      if (!line) break;
      runningFeedback.add(line.id);
      const stop = heartbeat(() => store.heartbeatFeedback(line.id));
      try {
        await processFeedbackLine(line, await realFeedbackDeps());
      } finally {
        stop();
        runningFeedback.delete(line.id);
      }
    }
  } catch (err) {
    console.error("[concept-board] feedback lane failed:", (err as Error).message);
  } finally {
    feedbackBusy = false;
  }
}

async function pumpSends(): Promise<void> {
  if (sendBusy) return;
  sendBusy = true;
  try {
    for (;;) {
      const concept = await store.claimNextSend();
      if (!concept) break;
      runningSends.add(concept.id);
      const stop = heartbeat(() => store.heartbeatSend(concept.id));
      let outcome: "sent" | "requeued" | "failed" = "failed";
      try {
        outcome = (await processSend(concept, await realSendDeps())).outcome;
      } finally {
        stop();
        runningSends.delete(concept.id);
      }
      // A requeued (busy) send should not spin; let the sweep pick it up.
      if (outcome === "requeued") break;
    }
  } catch (err) {
    console.error("[concept-board] send lane failed:", (err as Error).message);
  } finally {
    sendBusy = false;
  }
}

/** Called right after a line is queued or a send is requested, so the first item starts without waiting for the sweep. */
export function kickConceptBoardWorker(): void {
  if (!started) return;
  void pumpFeedback();
  void pumpSends();
}

export async function startConceptBoardWorker(): Promise<void> {
  if (started) return;
  if (process.env.RAILWAY_ENVIRONMENT_NAME === "production") {
    console.log("[concept-board] worker idle on production (board is staging-only for now)");
    return;
  }
  started = true;
  const sweep = async () => {
    const recovered = await store.reclaimStale(CONCEPT_BOARD_STALE_MS, Array.from(runningFeedback), Array.from(runningSends)).catch((err) => {
      console.error("[concept-board] reclaim failed:", (err as Error).message);
      return 0;
    });
    if (recovered) console.log(`[concept-board] requeued ${recovered} stale item(s)`);
    void pumpFeedback();
    void pumpSends();
  };
  const timer = setInterval(() => void sweep(), CONCEPT_BOARD_SWEEP_MS);
  timer.unref?.();
  void sweep();
}
