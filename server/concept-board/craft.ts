/**
 * Craft check — letter-by-letter lettering read of a cheap thumbnail.
 *
 * One vision call reads the main lettering and any other words in the
 * drawing. `brief.exactWords` is the source of truth: whatever the operator
 * typed (AU or US spelling) is the correct spelling. A miss gets the renderer a
 * redo with the word spelled out; after CRAFT_RETRIES redos (worker.ts) the
 * concept is dropped (status `dropped`, drop_reason `spelling`) and never
 * counts as taste.
 * Extra words drawn into the scene are fine when they are spelled correctly.
 */
import sharp from "sharp";
import { catalogueDraftCostUsd } from "@shared/catalogueBulkImport";
import { compareLettering, spellOut, type ConceptBoardBrief, type ConceptCraft } from "@shared/conceptBoard";
import { anthropicApiKey, runConceptEngine, takeConceptEngineUsage, type ConceptEngine, type ConceptUserContent } from "../concept-engine";

const CRAFT_TIMEOUT_MS = 60_000;
const READ_PX = 768;

type LetteringRead = { mainText: string; otherText: string[]; otherTextMisspelled: string[] };

const CRAFT_SYSTEM = [
  "You read the lettering on a t-shirt graphic exactly as printed, letter by letter. Return JSON only:",
  "{\"mainText\": string, \"otherText\": string[], \"otherTextMisspelled\": string[]}",
  "mainText: the main caption / headline lettering, transcribed EXACTLY as the letters appear, including any misspelling, doubled or missing letters, and swapped characters. Empty string when there is no main caption.",
  "otherText: any other legible words inside the drawing (labels, signs, tags, packaging), each transcribed exactly.",
  "otherTextMisspelled: the subset of otherText that is misspelled or garbled (nonsense letter runs count as misspelled).",
  "Never correct a word. Never guess an intended word. Transcribe what is physically there.",
].join("\n");

const CRAFT_ENGINE: ConceptEngine<LetteringRead> = {
  id: "concept-board-craft",
  logTag: "[concept-board:craft]",
  noun: "Lettering reader",
  system: CRAFT_SYSTEM,
  maxTokens: 400,
  parse(raw: unknown) {
    const obj = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null;
    if (!obj || typeof obj !== "object") return null;
    const list = (value: unknown) => (Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : []);
    return [{ mainText: String(obj.mainText ?? "").trim(), otherText: list(obj.otherText), otherTextMisspelled: list(obj.otherTextMisspelled) }];
  },
};

/** Transparent art is read on the garment it was drawn for, so pale lettering on dark shirts stays legible. */
export async function flattenForRead(png: Buffer, garment: ConceptBoardBrief["garment"]): Promise<Buffer> {
  const background = garment === "light" ? { r: 244, g: 241, b: 234 } : { r: 26, g: 26, b: 26 };
  return sharp(png).flatten({ background }).resize({ width: READ_PX, height: READ_PX, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}

export type CraftCheckResult = { craft: Omit<ConceptCraft, "attempts">; costUsd: number | null };

/** Reads one render. `run` is injectable for tests. */
export async function checkLettering(
  png: Buffer,
  brief: Pick<ConceptBoardBrief, "exactWords" | "garment">,
  run: (engine: ConceptEngine<LetteringRead>, content: ConceptUserContent, timeoutMs: number) => Promise<LetteringRead[]> = runConceptEngine,
): Promise<CraftCheckResult> {
  if (!anthropicApiKey()) {
    return { craft: { status: "skipped", readText: "", missing: [], extra: [], misspelled: [], fix: "", costUsd: null }, costUsd: null };
  }
  const image = await flattenForRead(png, brief.garment);
  const [read] = await run(
    CRAFT_ENGINE,
    [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image.toString("base64") } },
      { type: "text", text: brief.exactWords ? "Transcribe the lettering exactly. JSON only." : "There may be no caption. Transcribe any words exactly. JSON only." },
    ],
    CRAFT_TIMEOUT_MS,
  );
  const usage = takeConceptEngineUsage();
  const costUsd = usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null;
  // With no required caption, every legible word is in-drawing text: only misspellings fail.
  const verdict = brief.exactWords
    ? compareLettering(brief.exactWords, read.mainText, read.otherTextMisspelled)
    : compareLettering("", "", read.otherTextMisspelled);
  const readText = [read.mainText, ...read.otherText].filter(Boolean).join(" / ").slice(0, 300);
  return {
    craft: {
      status: verdict.pass ? "pass" : "fail",
      readText,
      missing: verdict.missing,
      extra: verdict.extra,
      misspelled: verdict.misspelled,
      fix: "",
      costUsd,
    },
    costUsd,
  };
}

/** The redo instruction: the exact words spelled out, plus the misspelled in-drawing words to fix. */
export function letterNoteFor(exactWords: string, craft: Pick<ConceptCraft, "misspelled">): string {
  const parts: string[] = [];
  if (exactWords.trim()) parts.push(`Text reads exactly: "${exactWords.trim()}". Spell every word exactly as given: ${spellOut(exactWords)}.`);
  if (craft.misspelled.length) parts.push(`Every other word in the drawing is a real, correctly spelled word (the previous draft garbled: ${craft.misspelled.slice(0, 4).join(", ")}).`);
  return parts.join(" ");
}
