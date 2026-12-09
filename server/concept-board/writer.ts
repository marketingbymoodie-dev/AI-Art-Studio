/**
 * Concept Board brief writer. One Anthropic call per feedback line turns the
 * lever + text + context (targets, seeds, approved taste rules) into N briefs
 * that are already valid input for the Petposterous apparel render.
 */
import {
  CONCEPT_BOARD_ASPECT,
  CONCEPT_BOARD_MAX_PER_LINE,
  negativePhrasing,
  type ConceptBoardBrief,
  type ConceptBoardLever,
} from "@shared/conceptBoard";
import { catalogueDraftCostUsd } from "@shared/catalogueBulkImport";
import { PETPOSTEROUS_PROMPT_PROFILE } from "@shared/packs/petposterous";
import { PETPOSTEROUS_VISUAL_SYSTEMS } from "@shared/petposterousCreative";
import { runConceptEngine, takeConceptEngineUsage, type ConceptEngine } from "../concept-engine";

export const WRITER_TIMEOUT_MS = 120_000;

const APPAREL_LOOKS = PETPOSTEROUS_VISUAL_SYSTEMS.filter((look) => look.compatibility.apparel !== "hidden");
const HUMOR_IDS = PETPOSTEROUS_PROMPT_PROFILE.humorOptions.map((option) => option.id);
const LOOK_IDS = APPAREL_LOOKS.map((look) => look.id);

export type WriterTarget = { number: number; brief: ConceptBoardBrief; tags: string[]; familyName: string };
export type WriterSeed = {
  title: string;
  punchline: string;
  species: string;
  humourOperator: string;
  artStyle: string;
  funnyTruth: string;
  deviceText: string;
  sales: number;
  atc: number;
  status: string;
};

export type WriterInput = {
  lever: ConceptBoardLever;
  text: string;
  count: number;
  targets: WriterTarget[];
  seeds: WriterSeed[];
  tasteMarkdown: string;
  /** Style traits only, from a reference that is not supplying a kept part. Never content. */
  styleTraits?: string | null;
  /**
   * Kept parts of the operator's own designs: which part comes from which
   * reference, and a plain-text description of each. Everything else follows `text`.
   */
  keepBrief?: string | null;
  /** Format menu (slug: name — description, track record). Empty = no format field required. */
  formatMenu?: string;
  /** Patterns-only research grounding (recurring subjects, buyer sayings). */
  research?: string;
  /** Rewrite concepts that use banned negative phrasing (one retry); leftovers are tagged. */
  positiveOnly?: boolean;
};

export type WrittenBrief = ConceptBoardBrief & { tags: string[]; format: string | null };

export type WriterOutput = {
  family: string;
  briefs: WrittenBrief[];
  costUsd: number | null;
  model: string;
};

function clip(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function normaliseBrief(raw: unknown, fallback: Partial<ConceptBoardBrief>): WrittenBrief | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const concept = clip(row.concept, 420);
  if (!concept) return null;
  const humor = HUMOR_IDS.includes(String(row.humor)) ? String(row.humor) : fallback.humor && HUMOR_IDS.includes(fallback.humor) ? fallback.humor : "dry";
  const look = LOOK_IDS.includes(String(row.look)) ? String(row.look) : fallback.look && LOOK_IDS.includes(fallback.look) ? fallback.look : "editorial-deadpan";
  const garment = row.garment === "light" ? "light" : row.garment === "dark" ? "dark" : fallback.garment ?? "dark";
  const maxWords = PETPOSTEROUS_PROMPT_PROFILE.concept?.punchlineMaxWords ?? 6;
  let exactWords = clip(row.exactWords, 120);
  if (exactWords.split(/\s+/).filter(Boolean).length > maxWords) exactWords = "";
  const tags = Array.isArray(row.tags)
    ? row.tags.map((tag) => clip(tag, 40).toLowerCase()).filter(Boolean).slice(0, 8)
    : [];
  return {
    title: clip(row.title, 60) || concept.slice(0, 40),
    concept,
    species: clip(row.species, 40) || fallback.species || "dog",
    humor,
    look,
    exactWords,
    garment,
    aspect: CONCEPT_BOARD_ASPECT,
    tags,
    format: clip(row.format, 60) || null,
  };
}

export function buildWriterSystem(input: WriterInput): string {
  const looks = APPAREL_LOOKS.map((look) => `- ${look.id}: ${look.label}`).join("\n");
  const humours = PETPOSTEROUS_PROMPT_PROFILE.humorOptions.map((option) => `- ${option.id}: ${option.label}`).join("\n");
  const leverRule =
    input.lever === "edit"
      ? "LEVER = EDIT. Rewrite the target brief with only the requested change applied. Keep everything else — subject, joke, layout, wording — as it was. Return exactly 1 brief. Keep the target's family name."
      : input.lever === "range"
        ? `LEVER = RANGE. Write ${input.count} new briefs in the same vein as the target(s): same joke territory, same look unless the feedback says otherwise, each a distinct scene — never a paraphrase of the target or of each other. Keep the target's family name.`
        : `LEVER = NEW. Write ${input.count} fresh briefs from the feedback and the house examples. Give the set one short family name (2–3 words, like "Bone Duty") that names the joke territory.`;
  return [
    "You write design briefs for Petposterous, a pet-humour print brand. Return only JSON.",
    PETPOSTEROUS_PROMPT_PROFILE.creativeBase,
    PETPOSTEROUS_PROMPT_PROFILE.textRule,
    "Every brief is for a t-shirt graphic: one readable scene, 1–2 subjects, minimal props, a clear visual punchline.",
    input.keepBrief?.trim()
      ? "The operator is reworking designs they own. The KEEPING block names which part comes from which reference, in order (for example layout and lettering from reference 1, pose from reference 2). Keep those parts. Everything else follows the FEEDBACK text. A style-trait reference, if one is also attached, still supplies palette, line weight, layout, texture, and finish only."
      : "The joke is always ours. Reference material, when given, supplies STYLE TRAITS ONLY (palette, line weight, layout, texture, finish). Never reuse another brand's subject, scene, joke, wording or character.",
    leverRule,
    input.tasteMarkdown.trim() ? `HOUSE RULES (always obey):\n${input.tasteMarkdown.trim()}` : "",
    input.formatMenu?.trim()
      ? `JOKE FORMATS (file every brief under one; spread the set across formats with a track record, with at most a third in formats that have none):\n${input.formatMenu.trim()}\nformat: the slug. If no slug fits, give a short new format name prefixed "new:" (e.g. "new:pet horoscope").`
      : "",
    input.research?.trim()
      ? `NICHE RESEARCH (patterns only — what sells and how buyers talk; never a competitor's design):\n${input.research.trim()}\nLean on recurring subjects. When words are used, prefer something owners really say over invented shirt-speak.`
      : "",
    `Allowed humor ids:\n${humours}`,
    `Allowed look ids:\n${looks}`,
    "exactWords: the lettering on the design, 6 words or fewer, or an empty string when the picture carries the joke (prefer empty).",
    "garment: \"dark\" or \"light\" — the shirt the art must read on.",
    "tags: 2–5 short lowercase tags prefixed style:, theme: or joke: (e.g. \"style:deadpan\", \"theme:bed\", \"joke:territory\").",
    input.positiveOnly
      ? "concept is written POSITIVELY: say what IS in the scene. The words do not, don't, never, avoid, without and must not are banned — describe the presence of things, not absences (write \"the bed is empty\", not \"no one is on the bed\")."
      : "",
    `Return only {"family": string, "briefs": [{"title": string, "concept": string, "species": string, "humor": string, "look": string, "exactWords": string, "garment": "dark"|"light", "tags": string[]${input.formatMenu?.trim() ? ', "format": string' : ""}}]} with exactly ${input.count} briefs. concept is 1–3 sentences describing the scene and the visual punchline.`,
  ].filter(Boolean).join("\n\n");
}

const REWRITE_ENGINE: ConceptEngine<{ index: number; concept: string }> = {
  id: "concept-board-positive-rewrite",
  logTag: "[concept-board-writer:positive]",
  noun: "Brief writer",
  system: [
    "You rewrite design-brief sentences so they only describe what IS in the scene. Return JSON only: {\"rewrites\": [{\"index\": int, \"concept\": string}]}.",
    "Keep the subject, joke and layout identical. Replace every absence with a presence (\"no moon\" → \"a clear night sky\"; \"the dog doesn't move\" → \"the dog lies still\").",
    "Banned words: do not, don't, never, avoid, without, must not. 1–3 sentences each.",
  ].join("\n"),
  maxTokens: 2000,
  parse(raw) {
    const list = (raw as { rewrites?: unknown })?.rewrites;
    if (!Array.isArray(list)) return null;
    const rows = list
      .map((item) => ({ index: Math.round(Number((item as { index?: unknown })?.index)), concept: clip((item as { concept?: unknown })?.concept, 420) }))
      .filter((row) => Number.isFinite(row.index) && row.concept);
    return rows.length ? rows : null;
  },
};

/**
 * Positive-only lint on `concept` (not on exactWords — lettering is whatever the
 * operator wants). One rewrite call for the offending briefs; anything still
 * negative is tagged lint:negative so the operator can see it.
 */
export async function lintPositive(
  briefs: WrittenBrief[],
  run: typeof runConceptEngine = runConceptEngine,
): Promise<{ briefs: WrittenBrief[]; costUsd: number | null; rewritten: number; tagged: number }> {
  const offending = briefs.map((brief, index) => ({ brief, index })).filter(({ brief }) => negativePhrasing(brief.concept).length);
  if (!offending.length) return { briefs, costUsd: null, rewritten: 0, tagged: 0 };
  let costUsd: number | null = null;
  let rewrites: Array<{ index: number; concept: string }> = [];
  try {
    rewrites = await run(
      REWRITE_ENGINE,
      offending.map(({ brief, index }) => `${index}: ${brief.concept}`).join("\n"),
      WRITER_TIMEOUT_MS,
    );
    const usage = takeConceptEngineUsage();
    costUsd = usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null;
  } catch {
    rewrites = [];
  }
  let rewritten = 0;
  let tagged = 0;
  const out = briefs.map((brief, index) => {
    if (!offending.some((row) => row.index === index)) return brief;
    const rewrite = rewrites.find((row) => row.index === index);
    if (rewrite && !negativePhrasing(rewrite.concept).length) {
      rewritten += 1;
      return { ...brief, concept: rewrite.concept };
    }
    tagged += 1;
    return { ...brief, tags: Array.from(new Set([...brief.tags, "lint:negative"])) };
  });
  return { briefs: out, costUsd, rewritten, tagged };
}

export function buildWriterUser(input: WriterInput): string {
  const lines: string[] = [`FEEDBACK: ${input.text.trim()}`];
  if (input.keepBrief?.trim()) lines.push(input.keepBrief.trim());
  if (input.targets.length) {
    lines.push("TARGETS:");
    for (const target of input.targets) {
      lines.push(`#${target.number} (family "${target.familyName}") ${JSON.stringify({ ...target.brief, tags: target.tags })}`);
    }
  }
  if (input.seeds.length) {
    lines.push("HOUSE EXAMPLES (our own designs, best sellers first — the vein to work in, not scenes to repeat):");
    for (const seed of input.seeds) {
      const perf = seed.sales || seed.atc ? ` sales=${seed.sales} atc=${seed.atc}` : "";
      lines.push(`- ${seed.title || seed.punchline || "(untitled)"} [${seed.status}${perf}] species=${seed.species} humour=${seed.humourOperator} style=${seed.artStyle} truth="${seed.funnyTruth}" device="${seed.deviceText}" words="${seed.punchline}"`);
    }
  }
  if (input.styleTraits?.trim()) {
    lines.push(`STYLE TRAITS FROM REFERENCE (traits only, no content):\n${input.styleTraits.trim()}`);
  }
  return lines.join("\n");
}

export async function writeBriefs(input: WriterInput): Promise<WriterOutput> {
  const count = Math.min(CONCEPT_BOARD_MAX_PER_LINE, Math.max(1, input.count));
  const target = input.targets[0];
  const fallback: Partial<ConceptBoardBrief> = target
    ? { humor: target.brief.humor, look: target.brief.look, garment: target.brief.garment, species: target.brief.species }
    : {};
  const engine: ConceptEngine<{ family: string; briefs: WrittenBrief[] }> = {
    id: "concept-board-writer",
    logTag: "[concept-board-writer]",
    noun: "Brief writer",
    system: buildWriterSystem({ ...input, count }),
    maxTokens: Math.min(16_000, 400 + count * 260),
    parse(raw) {
      if (!raw || typeof raw !== "object") return null;
      const row = raw as { family?: unknown; briefs?: unknown };
      const list = Array.isArray(row.briefs) ? row.briefs : [];
      const briefs = list.map((item) => normaliseBrief(item, fallback)).filter((item): item is NonNullable<typeof item> => item != null);
      if (!briefs.length) return null;
      const family = clip(row.family, 60) || target?.familyName || briefs[0].title;
      return [{ family, briefs: briefs.slice(0, count) }];
    },
  };
  const [result] = await runConceptEngine(engine, buildWriterUser(input), WRITER_TIMEOUT_MS);
  const usage = takeConceptEngineUsage();
  let costUsd = usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null;
  let briefs = result.briefs;
  if (input.positiveOnly) {
    const linted = await lintPositive(briefs);
    briefs = linted.briefs;
    if (linted.costUsd != null) costUsd = (costUsd ?? 0) + linted.costUsd;
  }
  return { family: result.family, briefs, costUsd, model: usage?.model || "" };
}
