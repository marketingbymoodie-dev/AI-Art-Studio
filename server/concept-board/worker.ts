/**
 * Concept Board background worker.
 * Lane 1: feedback lines, one at a time, appending a thumbnail after each render.
 * Lane 2: sends to Design Studio, one at a time — the only place the premium
 * pipeline is called. Approving / dud-ing never touches either lane.
 * Lane 3: research runs (web search restricted to approved domains; see research.ts).
 */
import {
  CONCEPT_BOARD_MAX_PER_LINE,
  formatSlug,
  type ConceptBoardBrief,
  type ConceptBoardLever,
  type ConceptBoardPromptShape,
  type ConceptCraft,
} from "@shared/conceptBoard";
import type { ImageRenderer } from "../generation-providers";
import * as store from "./store";
import type { ConceptRow, FeedbackRow, FormatRow, ResearchRunRow } from "./store";
import type { WriterInput, WriterOutput } from "./writer";
import type { CheapRenderResult } from "./render";
import type { CraftCheckResult } from "./craft";
import { formatMenuMarkdown, matchFormat, type FormatView } from "./formats";
import {
  buildKeepBrief,
  hasStoredReference,
  isCloserReference,
  keepReferenceInstruction,
  readReferenceRecord,
  removeStoredReferenceFiles,
  splitSavedReferenceText,
  type KeepPart,
} from "./reference";
import type { ScoreInput, ScoredConcept } from "./score";

export const CONCEPT_BOARD_SWEEP_MS = 5_000;
export const CONCEPT_BOARD_HEARTBEAT_MS = 20_000;
export const CONCEPT_BOARD_STALE_MS = 10 * 60 * 1000;
/** Redos after a failed lettering read before the concept is dropped. */
export const CRAFT_RETRIES = 2;

export type FeedbackDeps = {
  resolveRenderer: (brand: string) => Promise<ImageRenderer>;
  writeBriefs: (input: WriterInput) => Promise<WriterOutput>;
  renderThumbnail: (args: {
    brand: string;
    brief: ConceptBoardBrief;
    renderer: ImageRenderer;
    referencePng?: Buffer | null;
    referenceImages?: Buffer[] | null;
    referenceNote?: string | null;
    editNote?: string | null;
    letterNote?: string | null;
    promptShape?: ConceptBoardPromptShape | null;
  }) => Promise<CheapRenderResult>;
  readArtwork: (path: string) => Promise<Buffer>;
  seedsForLine: (brand: string, seedCandidateIds: string[]) => Promise<WriterInput["seeds"]>;
  tasteMarkdown: (brand: string) => Promise<string>;
  /** Reference URL → plain-text style traits. Returns text only; the image never leaves this call. */
  styleTraitsFromUrl: (url: string) => Promise<{ text: string; costUsd: number | null }>;
  /** Stored upload (concept-board/refs/{uuid}.jpg) → the JPEG bytes. */
  readStoredReference?: (path: string) => Promise<Buffer>;
  /** Those bytes → style trait text. Same vision call a URL uses. Not used for a kept part. */
  traitsFromImage?: (image: Buffer) => Promise<{ text: string; costUsd: number | null }>;
  /** Own design, kept parts only. Plain text; the content-word filter does not run. */
  describeKeptParts?: (image: Buffer, parts: KeepPart[]) => Promise<{ text: string; costUsd: number | null }>;
  /**
   * Style-only files are deleted once their traits are saved.
   * A closer-mode line keeps every stored file until its thumbnails finish or fail, and also deletes them on cancel or a terminal failure.
   */
  removeStoredReference?: (path: string) => Promise<void>;
  /** Letter-by-letter lettering read of a render. Vision in, verdict out — never the renderer's input. */
  craftCheck: (png: Buffer, brief: ConceptBoardBrief) => Promise<CraftCheckResult>;
  /** Redo note for a failed read (exact words spelled out). */
  letterNote: (exactWords: string, craft: Pick<ConceptCraft, "misspelled">) => string;
  /** Format taxonomy with hit rates; the writer's menu and the scorer's track record. */
  formatsForBrand: (brand: string) => Promise<FormatView[]>;
  /** Patterns-only research grounding. */
  researchForBrand: (brand: string) => Promise<{ markdown: string; sayings: Array<{ id: string; text: string }> }>;
  /** Text-only score / saying / rights pass for the line's concepts. */
  scoreLine: (input: ScoreInput) => Promise<{ scored: ScoredConcept[]; costUsd: number | null }>;
  /** Board setting: house (default) or structured prompt for cheap renders. */
  promptShapeFor: (brand: string) => Promise<ConceptBoardPromptShape>;
  store: Pick<
    typeof store,
    | "conceptsByNumber"
    | "conceptsById"
    | "listConcepts"
    | "listFamilies"
    | "createFamily"
    | "allocateNumber"
    | "insertConcept"
    | "insertFormats"
    | "appendProduced"
    | "feedbackCancelRequested"
    | "finishFeedback"
    | "saveStyleTraits"
    | "saveConceptScore"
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

/**
 * A plain https URL goes through styleTraitsFromUrl unchanged.
 * Stored uploads without a kept part become style traits.
 * An own file that supplies a kept part is described for those parts only, and its JPEG is returned for the renderer.
 */
async function resolveReference(
  raw: string,
  deps: Pick<FeedbackDeps, "styleTraitsFromUrl" | "readStoredReference" | "traitsFromImage" | "describeKeptParts">,
): Promise<{ text: string; costUsd: number | null; keepBrief: string | null; keepImages: Buffer[]; keepInstruction: string | null }> {
  if (!hasStoredReference(raw)) {
    const traits = await deps.styleTraitsFromUrl(raw);
    return { text: traits.text, costUsd: traits.costUsd, keepBrief: null, keepImages: [], keepInstruction: null };
  }
  const { urls, files } = readReferenceRecord(raw);
  const chunks: string[] = [];
  const kept: Array<{ keep: KeepPart[]; text: string; image: Buffer }> = [];
  let costUsd: number | null = null;
  const add = (cost: number | null) => {
    if (cost != null) costUsd = (costUsd ?? 0) + cost;
  };
  for (const url of urls) {
    const traits = await deps.styleTraitsFromUrl(url);
    if (traits.text.trim()) chunks.push(traits.text.trim());
    add(traits.costUsd);
  }
  if (files.length && (!deps.readStoredReference || !deps.traitsFromImage)) {
    throw new Error("Stored reference images are not available on this worker.");
  }
  if (files.some((file) => file.own && file.keep.length) && !deps.describeKeptParts) {
    throw new Error("Stored reference images are not available on this worker.");
  }
  for (const file of files) {
    const image = await deps.readStoredReference!(file.path);
    if (file.own && file.keep.length) {
      const described = await deps.describeKeptParts!(image, file.keep);
      if (described.text.trim()) kept.push({ keep: file.keep, text: described.text.trim(), image });
      add(described.costUsd);
    } else {
      const traits = await deps.traitsFromImage!(image);
      if (traits.text.trim()) chunks.push(traits.text.trim());
      add(traits.costUsd);
    }
  }
  const keepBrief = kept.length ? buildKeepBrief(kept) : null;
  const text = chunks.join("\n\n");
  if (!text && !keepBrief) throw new Error("No usable style traits came back from that reference.");
  return {
    text,
    costUsd,
    keepBrief,
    keepImages: kept.map((item) => item.image),
    keepInstruction: kept.length ? keepReferenceInstruction(kept) : null,
  };
}

/** Runs one claimed feedback line to completion. Each thumbnail is stored as soon as it renders. */
export async function processFeedbackLine(line: FeedbackRow, deps: FeedbackDeps): Promise<{ produced: number[] }> {
  const log = deps.log ?? ((message: string) => console.log(`[concept-board] ${message}`));
  const brand = line.brand;
  const produced: number[] = [];
  let writerCostUsd: number | null = null;
  let passesCostUsd: number | null = null;
  const addPasses = (cost: number | null | undefined) => {
    if (cost != null) passesCostUsd = (passesCostUsd ?? 0) + cost;
  };
  let storedReferencesRemoved = false;
  const dropStoredReferences = async () => {
    if (storedReferencesRemoved) return;
    storedReferencesRemoved = true;
    if (!deps.removeStoredReference) return;
    await removeStoredReferenceFiles(line.referenceUrl, deps.removeStoredReference);
  };
  try {
    const renderer = await deps.resolveRenderer(brand);
    const promptShape = await deps.promptShapeFor(brand).catch(() => "house" as const);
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
    let formats = await deps.formatsForBrand(brand).catch(() => [] as FormatView[]);
    const research = await deps.researchForBrand(brand).catch(() => ({ markdown: "", sayings: [] }));
    const formatMenu = formatMenuMarkdown(formats);

    // Style-only references become text and their files are deleted here.
    // A closer line (an own file supplying a kept part) keeps the JPEGs until every thumbnail has finished or failed.
    const closer = isCloserReference(line.referenceUrl);
    let styleTraits: string | null = null;
    let keepBrief: string | null = null;
    let keepImages: Buffer[] = [];
    let keepInstruction: string | null = null;
    if (line.styleTraits) {
      if (closer) {
        const split = splitSavedReferenceText(line.styleTraits);
        styleTraits = split.style || null;
        keepBrief = split.keep || null;
      } else {
        styleTraits = line.styleTraits;
      }
    }
    if (line.referenceUrl && !line.styleTraits) {
      const resolved = await resolveReference(line.referenceUrl, deps);
      styleTraits = resolved.text.trim() ? resolved.text : null;
      keepBrief = resolved.keepBrief;
      keepImages = resolved.keepImages;
      keepInstruction = resolved.keepInstruction;
      writerCostUsd = (writerCostUsd ?? 0) + (resolved.costUsd ?? 0);
      const saved = [styleTraits, keepBrief].filter((part) => part && part.trim()).join("\n\n");
      await deps.store.saveStyleTraits(line.id, saved);
      if (!closer) await dropStoredReferences();
    } else if (line.styleTraits && !closer) {
      await dropStoredReferences();
    }
    if (closer && !keepImages.length) {
      const files = readReferenceRecord(line.referenceUrl || "").files.filter((file) => file.own && file.keep.length);
      if (!deps.readStoredReference) throw new Error("Stored reference images are not available on this worker.");
      keepInstruction = keepReferenceInstruction(files);
      for (const file of files) keepImages.push(await deps.readStoredReference(file.path));
    }

    // Edit: one rewritten brief per target, rendered as an image edit of that thumbnail.
    // Range / new: a batch of briefs, each a fresh render.
    const jobs: Array<{ brief: ConceptBoardBrief; tags: string[]; formatId: string | null; parent: ConceptRow | null; familyId: string; editNote: string | null }> = [];
    const positiveOnly = promptShape === "structured";
    // The writer files each brief under a format slug; "new:<name>" becomes a proposed format for the operator.
    const resolveFormat = async (raw: string | null, parent: ConceptRow | null): Promise<string | null> => {
      if (!raw) return parent?.formatId ?? null;
      const matched = matchFormat(formats, raw.replace(/^new:/i, ""));
      if (matched) return matched.id;
      const name = raw.replace(/^new:/i, "").trim().slice(0, 60);
      const slug = formatSlug(name);
      if (!slug) return parent?.formatId ?? null;
      const inserted = await deps.store.insertFormats([{ brand, slug, name, description: "", status: "proposed", origin: "board" }]).catch(() => [] as FormatRow[]);
      if (inserted[0]) {
        formats = [...formats, { ...inserted[0], hitRate: { formatId: inserted[0].id, nicheHits: 0, nicheObserved: 0, nicheRate: null, ownMade: 0, ownHits: 0, ownRate: null, approvalRate: null, approvalCount: 0, blendWeight: 0, blendedRate: null }, points: 15 }];
        return inserted[0].id;
      }
      return matchFormat(formats, name)?.id ?? parent?.formatId ?? null;
    };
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
          keepBrief,
          formatMenu,
          research: research.markdown,
          positiveOnly,
        });
        writerCostUsd = (writerCostUsd ?? 0) + (written.costUsd ?? 0);
        const brief = written.briefs[0];
        if (!brief) throw new Error("The writer returned no brief.");
        jobs.push({ brief: stripTags(brief), tags: brief.tags, formatId: await resolveFormat(brief.format, target), parent: target, familyId: target.familyId, editNote: line.text });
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
        keepBrief,
        formatMenu,
        research: research.markdown,
        positiveOnly,
      });
      // Add the brief-writer cost onto any reference-vision cost already counted. Replacing it dropped that spend on new and range lines.
      writerCostUsd = (writerCostUsd ?? 0) + (written.costUsd ?? 0);
      const parent = kind === "range" ? targetRows[0] : null;
      const familyId = parent ? parent.familyId : (await deps.store.createFamily(brand, written.family || "Untitled", line.id)).id;
      for (const brief of written.briefs.slice(0, count)) {
        jobs.push({ brief: stripTags(brief), tags: brief.tags, formatId: await resolveFormat(brief.format, parent), parent, familyId, editNote: null });
      }
    }
    if (!jobs.length) throw new Error("The writer returned no briefs.");

    let failures = 0;
    let dropped = 0;
    let lastError = "";
    const insertedIds: string[] = [];
    for (const job of jobs) {
      if (await deps.store.feedbackCancelRequested(line.id)) throw new FeedbackCancelled();
      try {
        const referencePng = keepImages.length ? null : job.editNote && job.parent ? await deps.readArtwork(job.parent.artworkPath) : null;
        // Render → read the lettering → redo with the words spelled out → drop after CRAFT_RETRIES.
        let rendered: CheapRenderResult | null = null;
        let craft: ConceptCraft = { status: "skipped", attempts: 0, readText: "", missing: [], extra: [], misspelled: [], fix: "", costUsd: null };
        let letterNote: string | null = null;
        let renderCost: number | null = null;
        let usage: unknown = null;
        let durationMs = 0;
        for (let attempt = 1; attempt <= CRAFT_RETRIES + 1; attempt++) {
          rendered = await deps.renderThumbnail({
            brand,
            brief: job.brief,
            renderer,
            referencePng,
            editNote: job.editNote,
            letterNote,
            promptShape,
            ...(keepImages.length ? { referenceImages: keepImages, referenceNote: keepInstruction } : {}),
          });
          if (rendered.costUsd != null) renderCost = (renderCost ?? 0) + rendered.costUsd;
          usage = rendered.usage;
          durationMs += rendered.durationMs;
          let check: CraftCheckResult;
          try {
            check = await deps.craftCheck(rendered.png, job.brief);
          } catch (err) {
            log(`craft check skipped: ${err instanceof Error ? err.message : String(err)}`);
            check = { craft: { status: "skipped", readText: "", missing: [], extra: [], misspelled: [], fix: "", costUsd: null }, costUsd: null };
          }
          addPasses(check.costUsd);
          craft = { ...check.craft, attempts: attempt, fix: letterNote ? "respelled" : "", costUsd: (craft.costUsd ?? 0) + (check.costUsd ?? 0) || null };
          if (craft.status !== "fail") break;
          if (attempt > CRAFT_RETRIES) break;
          letterNote = deps.letterNote(job.brief.exactWords, craft);
          log(`lettering miss on "${job.brief.title}" (read "${craft.readText}"), redo ${attempt}/${CRAFT_RETRIES}`);
        }
        if (!rendered) throw new Error("No render came back.");
        const failed = craft.status === "fail";
        const number = await deps.store.allocateNumber(brand);
        const row = await deps.store.insertConcept({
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
          usage,
          costUsd: renderCost,
          durationMs,
          formatId: job.formatId,
          craft,
          status: failed ? "dropped" : "working",
          dropReason: failed ? "spelling" : null,
        });
        await deps.store.appendProduced(line.id, number, job.familyId);
        produced.push(number);
        if (failed) dropped += 1;
        else insertedIds.push(row.id);
        log(`#${number} ${failed ? "DROPPED (spelling) " : ""}${renderer.model}/${renderer.quality} ${renderCost != null ? `$${renderCost.toFixed(4)}` : "cost unknown"} ${durationMs}ms craft=${craft.status}×${craft.attempts}`);
      } catch (err) {
        failures += 1;
        lastError = err instanceof Error ? err.message : String(err);
        log(`render failed on "${line.text.slice(0, 60)}": ${lastError}`);
        // A config / credential problem fails every render; stop after the first.
        if (/not set|No model|credential|PROVIDER_CREDENTIAL|auth/i.test(lastError) || failures >= 3) throw new Error(lastError);
      }
    }

    // End of line: one text-only judge call scores every surviving concept (dropped rows are never scored).
    if (insertedIds.length) {
      try {
        const scoreCost = await scoreLineConcepts(brand, insertedIds, formats, research, deps);
        addPasses(scoreCost);
      } catch (err) {
        log(`score pass skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const notes: string[] = [];
    if (failures) notes.push(`${failures} of ${jobs.length} thumbnails failed: ${lastError}`);
    if (dropped) notes.push(`${dropped} dropped for spelling`);
    await dropStoredReferences();
    await deps.store.finishFeedback(line.id, {
      status: "done",
      error: notes.join(" · "),
      writerCostUsd,
      passesCostUsd,
    });
    return { produced };
  } catch (err) {
    await dropStoredReferences();
    if (err instanceof FeedbackCancelled) {
      await deps.store.finishFeedback(line.id, { status: "cancelled", writerCostUsd, passesCostUsd });
      return { produced };
    }
    const message = err instanceof Error ? err.message : String(err);
    await deps.store.finishFeedback(line.id, { status: "failed", error: message, writerCostUsd, passesCostUsd });
    return { produced };
  }
}

/** Score / saying / rights pass for a set of concept ids. Returns the judge call's cost. Also used by the rescore route. */
export async function scoreLineConcepts(
  brand: string,
  ids: string[],
  formats: FormatView[],
  research: { markdown: string; sayings: Array<{ id: string; text: string }> },
  deps: Pick<FeedbackDeps, "scoreLine" | "store">,
): Promise<number | null> {
  const concepts = (await deps.store.conceptsById(brand, ids)).filter((row) => row.status !== "dropped");
  if (!concepts.length) return null;
  const all = await deps.store.listConcepts(brand);
  const existing = all
    .filter((row) => (row.status === "approved" || row.status === "sent") && !ids.includes(row.id))
    .map((row) => ({ number: row.number, title: row.brief.title, exactWords: row.brief.exactWords }));
  const { scored, costUsd } = await deps.scoreLine({ concepts, formats, sayings: research.sayings, existing, grounding: research.markdown });
  for (const row of scored) {
    await deps.store.saveConceptScore(row.id, {
      score: row.score,
      breakdown: row.breakdown,
      why: row.why,
      saying: row.saying,
      sayingRecordId: row.sayingRecordId,
      rights: row.rights,
    });
  }
  return costUsd;
}

function stripTags(brief: ConceptBoardBrief & { tags: string[]; format?: string | null }): ConceptBoardBrief {
  const { tags: _tags, format: _format, ...rest } = brief;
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
let researchBusy = false;
const runningFeedback = new Set<string>();
const runningSends = new Set<string>();

export async function realFeedbackDeps(): Promise<FeedbackDeps> {
  const [
    { readConceptBoardEnv, resolveBoardRender, boardRenderer },
    { writeBriefs },
    { renderCheapThumbnail },
    { readLibraryObject, removeLibraryObject },
    { seedsForLine },
    { approvedTasteMarkdown },
    { styleTraitsFromUrl, extractStyleTraits, describeKeptParts },
    { checkLettering, letterNoteFor },
    { formatsWithHitRates },
    { researchGroundingMarkdown },
    { scoreConcepts },
  ] = await Promise.all([
    import("./config"),
    import("./writer"),
    import("./render"),
    import("../mockup-library-store"),
    import("./seeds"),
    import("./taste"),
    import("./reference"),
    import("./craft"),
    import("./formats"),
    import("./research"),
    import("./score"),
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
    readStoredReference: readLibraryObject,
    traitsFromImage: async (image) => {
      const result = await extractStyleTraits(image);
      return { text: result.text, costUsd: result.costUsd };
    },
    describeKeptParts: async (image, parts) => {
      const result = await describeKeptParts(image, parts);
      return { text: result.text, costUsd: result.costUsd };
    },
    removeStoredReference: async (path) => {
      await removeLibraryObject(path);
    },
    craftCheck: (png, brief) => checkLettering(png, brief),
    letterNote: letterNoteFor,
    formatsForBrand: formatsWithHitRates,
    researchForBrand: researchGroundingMarkdown,
    scoreLine: (input) => scoreConcepts(input),
    promptShapeFor: async (brand) => ((await store.readSettings(brand))?.promptShape === "structured" ? "structured" : "house"),
    store,
  };
}

async function pumpResearch(): Promise<void> {
  if (researchBusy) return;
  researchBusy = true;
  try {
    const { processResearchRun } = await import("./research");
    for (;;) {
      const run: ResearchRunRow | null = await store.claimNextResearchRun();
      if (!run) break;
      await processResearchRun(run);
    }
  } catch (err) {
    console.error("[concept-board] research lane failed:", (err as Error).message);
  } finally {
    researchBusy = false;
  }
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
  void pumpResearch();
}

export async function startConceptBoardWorker(): Promise<void> {
  if (started) return;
  if (process.env.RAILWAY_ENVIRONMENT_NAME === "production") {
    console.log("[concept-board] worker idle on production (board is staging-only for now)");
    return;
  }
  started = true;
  const sweep = async () => {
    const reclaimed = await store.reclaimStale(CONCEPT_BOARD_STALE_MS, Array.from(runningFeedback), Array.from(runningSends)).catch((err) => {
      console.error("[concept-board] reclaim failed:", (err as Error).message);
      return { recovered: 0, failedReferenceUrls: [] as string[] };
    });
    if (reclaimed.recovered) console.log(`[concept-board] requeued ${reclaimed.recovered} stale item(s)`);
    if (reclaimed.failedReferenceUrls.length) {
      const { removeLibraryObject } = await import("../mockup-library-store");
      for (const referenceUrl of reclaimed.failedReferenceUrls) {
        await removeStoredReferenceFiles(referenceUrl, removeLibraryObject);
      }
    }
    void pumpFeedback();
    void pumpSends();
    void pumpResearch();
  };
  const timer = setInterval(() => void sweep(), CONCEPT_BOARD_SWEEP_MS);
  timer.unref?.();
  void sweep();
}
