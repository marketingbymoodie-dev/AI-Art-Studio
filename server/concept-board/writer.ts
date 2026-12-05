/**
 * Concept Board brief writer. One Anthropic call per feedback line turns the
 * lever + text + context (targets, seeds, approved taste rules) into N briefs
 * that are already valid input for the Petposterous apparel render.
 */
import {
  CONCEPT_BOARD_ASPECT,
  CONCEPT_BOARD_MAX_PER_LINE,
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
  /** Style traits only, from a reference URL. Never content. */
  styleTraits?: string | null;
};

export type WriterOutput = {
  family: string;
  briefs: Array<ConceptBoardBrief & { tags: string[] }>;
  costUsd: number | null;
  model: string;
};

function clip(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function normaliseBrief(raw: unknown, fallback: Partial<ConceptBoardBrief>): (ConceptBoardBrief & { tags: string[] }) | null {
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
    "The joke is always ours. Reference material, when given, supplies STYLE TRAITS ONLY (palette, line weight, layout, texture, finish). Never reuse another brand's subject, scene, joke, wording or character.",
    leverRule,
    input.tasteMarkdown.trim() ? `HOUSE RULES (always obey):\n${input.tasteMarkdown.trim()}` : "",
    `Allowed humor ids:\n${humours}`,
    `Allowed look ids:\n${looks}`,
    "exactWords: the lettering on the design, 6 words or fewer, or an empty string when the picture carries the joke (prefer empty).",
    "garment: \"dark\" or \"light\" — the shirt the art must read on.",
    "tags: 2–5 short lowercase tags prefixed style:, theme: or joke: (e.g. \"style:deadpan\", \"theme:bed\", \"joke:territory\").",
    `Return only {"family": string, "briefs": [{"title": string, "concept": string, "species": string, "humor": string, "look": string, "exactWords": string, "garment": "dark"|"light", "tags": string[]}]} with exactly ${input.count} briefs. concept is 1–3 sentences describing the scene and the visual punchline.`,
  ].filter(Boolean).join("\n\n");
}

export function buildWriterUser(input: WriterInput): string {
  const lines: string[] = [`FEEDBACK: ${input.text.trim()}`];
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
  const engine: ConceptEngine<{ family: string; briefs: Array<ConceptBoardBrief & { tags: string[] }> }> = {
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
  const costUsd = usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null;
  return { family: result.family, briefs: result.briefs, costUsd, model: usage?.model || "" };
}
