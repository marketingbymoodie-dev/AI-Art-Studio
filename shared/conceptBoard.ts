/**
 * Concept Board — operator-only ideation board. Shared types, the cheap-model
 * catalogue with cost estimates, and the deterministic feedback-line parser.
 *
 * Nothing here reads a secret. Model/quality defaults come from Railway env
 * (CONCEPT_BOARD_IMAGE_MODEL / CONCEPT_BOARD_IMAGE_QUALITY); the on-board picker
 * overrides them per brand. The OpenAI key is env-only (OPENAI_API_KEY_CONCEPT_BOARD).
 */

export const CONCEPT_BOARD_MAX_PER_LINE = 50;
export const CONCEPT_BOARD_DEFAULT_COUNT = 10;
/** Thumbnails are drawn at the apparel aspect so the premium re-render keeps the layout. */
export const CONCEPT_BOARD_ASPECT = "3:4";
export const CONCEPT_BOARD_THUMB_PX = 512;

export type ConceptBoardQuality = "low" | "medium" | "high";
export const CONCEPT_BOARD_QUALITIES: ConceptBoardQuality[] = ["low", "medium", "high"];

export type ConceptBoardStatus = "working" | "approved" | "dud" | "sent";
export type ConceptBoardSendStatus = "queued" | "running" | "sent" | "failed";
export type ConceptBoardFeedbackStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type ConceptBoardLever = "new" | "edit" | "range";

/** USD per 1M tokens, same shape as server RENDERERS pricing. */
export type ConceptBoardPricing = { textInPerM: number; imageInPerM: number; outputPerM: number };

export type ConceptBoardModelOption = {
  id: string;
  label: string;
  /** Null when no pricing is known — the picker then shows "no estimate". */
  pricing: ConceptBoardPricing | null;
  /** True for the model named by CONCEPT_BOARD_IMAGE_MODEL. */
  envDefault?: boolean;
};

/** The structured brief every thumbnail is rendered from. Valid input for the premium re-render. */
export type ConceptBoardBrief = {
  title: string;
  concept: string;
  species: string;
  humor: string;
  look: string;
  exactWords: string;
  garment: "light" | "dark";
  aspect: string;
};

export type ConceptBoardSettingsView = {
  brand: string;
  brandLabel: string;
  model: string | null;
  quality: ConceptBoardQuality;
  /** Where the active model came from. */
  modelSource: "board" | "env" | "none";
  qualitySource: "board" | "env" | "default";
  keyConfigured: boolean;
  models: ConceptBoardModelOption[];
  /** Estimated USD per thumbnail for every model × quality, keyed `${model}|${quality}`. */
  estimates: Record<string, number | null>;
};

/** Models this codebase has rendered through the direct OpenAI Images client. */
const GPT_IMAGE_PRICING: ConceptBoardPricing = { textInPerM: 5, imageInPerM: 8, outputPerM: 30 };
export const CONCEPT_BOARD_KNOWN_MODELS: ConceptBoardModelOption[] = [
  { id: "gpt-image-2", label: "GPT-Image-2", pricing: GPT_IMAGE_PRICING },
  { id: "gpt-image-2.5-flare", label: "Flare (gpt-image-2.5)", pricing: GPT_IMAGE_PRICING },
];

/** `textIn,imageIn,output` USD per 1M tokens. */
export function parsePricingPerM(raw: string | null | undefined): ConceptBoardPricing | null {
  const parts = String(raw || "").split(",").map((part) => Number(part.trim()));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  return { textInPerM: parts[0], imageInPerM: parts[1], outputPerM: parts[2] };
}

export function conceptBoardModelOptions(env: {
  model?: string | null;
  pricingPerM?: string | null;
}): ConceptBoardModelOption[] {
  const envModel = String(env.model || "").trim();
  const envPricing = parsePricingPerM(env.pricingPerM);
  const options = CONCEPT_BOARD_KNOWN_MODELS.map((option) => ({ ...option }));
  if (envModel) {
    const known = options.find((option) => option.id === envModel);
    if (known) {
      known.envDefault = true;
      if (envPricing) known.pricing = envPricing;
    } else {
      options.unshift({ id: envModel, label: envModel, pricing: envPricing, envDefault: true });
    }
  }
  return options;
}

/** Output image tokens per quality at 1024×1024 (OpenAI image token table). */
const OUTPUT_TOKENS_1K: Record<ConceptBoardQuality, number> = { low: 272, medium: 1056, high: 4160 };
/** Rough text-input tokens for the composed Petposterous apparel prompt. */
const PROMPT_TEXT_TOKENS = 1500;

/** Mirrors server openAIImageSize(): short edge 1024, long edge a multiple of 16. */
export function conceptBoardAreaScale(aspect: string): number {
  const [w, h] = String(aspect || "1:1").split(":").map(Number);
  let ratio = w > 0 && h > 0 ? w / h : 1;
  ratio = Math.min(3, Math.max(1 / 3, ratio));
  if (Math.abs(ratio - 1) < 0.01) return 1;
  const long = Math.min(3840, Math.round((1024 * (ratio >= 1 ? ratio : 1 / ratio)) / 16) * 16);
  return (1024 * long) / (1024 * 1024);
}

/** Estimated USD for one text-only thumbnail. Null when the model has no pricing. */
export function estimateConceptCostUsd(
  option: ConceptBoardModelOption | null | undefined,
  quality: ConceptBoardQuality,
  aspect: string = CONCEPT_BOARD_ASPECT,
): number | null {
  if (!option?.pricing) return null;
  const outputTokens = OUTPUT_TOKENS_1K[quality] * conceptBoardAreaScale(aspect);
  const usd = (PROMPT_TEXT_TOKENS * option.pricing.textInPerM + outputTokens * option.pricing.outputPerM) / 1_000_000;
  return Math.round(usd * 1e5) / 1e5;
}

export function formatCents(usd: number | null | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return "no estimate";
  const cents = usd * 100;
  if (cents < 10) return `~${cents.toFixed(1)}c`;
  return `~${Math.round(cents)}c`;
}

export function conceptBoardEstimates(models: ConceptBoardModelOption[]): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const model of models) {
    for (const quality of CONCEPT_BOARD_QUALITIES) {
      out[`${model.id}|${quality}`] = estimateConceptCostUsd(model, quality);
    }
  }
  return out;
}

export function normalizeConceptBoardQuality(raw: unknown): ConceptBoardQuality | null {
  const value = String(raw ?? "").trim().toLowerCase();
  return (CONCEPT_BOARD_QUALITIES as string[]).includes(value) ? (value as ConceptBoardQuality) : null;
}

// ── Feedback parsing ─────────────────────────────────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, dozen: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
};

const COUNT_NOUNS = "(?:more|new|fresh|extra|other|further|variations?|variants?|versions?|ideas?|concepts?|takes?|riffs?|options?|designs?|of (?:them|those|these|it|that))";
const EDIT_WORDS = /\b(remake|redo|redraw|rework|edit|change|swap|replace|without|instead|fix|tweak|adjust|remove|add|drop the|turn|recolou?r|bigger|smaller|make it|make \d+|but with|lose the|keep the)\b/i;

export type ParsedFeedback = {
  lever: ConceptBoardLever;
  /** Concept numbers named in the line, in order, deduplicated. */
  targets: number[];
  /** How many thumbnails to make (per target for range; 1 per target for edit). */
  count: number;
  /** True when the line gave a count explicitly. */
  countExplicit: boolean;
};

function expandRanges(text: string): { text: string; numbers: number[] } {
  const numbers: number[] = [];
  const stripped = text.replace(/\b(\d{1,5})\s*(?:-|–|—|to)\s*(\d{1,5})\b/g, (_match, a: string, b: string) => {
    const start = Number(a);
    const end = Number(b);
    if (end >= start && end - start <= CONCEPT_BOARD_MAX_PER_LINE) {
      for (let n = start; n <= end; n++) numbers.push(n);
      return " ";
    }
    return `${a} ${b}`;
  });
  return { text: stripped, numbers };
}

/**
 * Three levers only. "107, ten more like it" → range on 107 ×10.
 * "remake 142 without the moons" → edit 142. "20 more pet-scheming scenes" → new ×20.
 * A digit followed by a count noun is a count, not a concept number.
 */
export function parseFeedbackLine(raw: string): ParsedFeedback {
  const lower = String(raw || "").toLowerCase().replace(/[#№]/g, " ");
  const ranged = expandRanges(lower);
  let text = ranged.text;
  let count: number | null = null;

  const digitCount = new RegExp(`\\b(\\d{1,3})\\s*(?:x\\s*)?${COUNT_NOUNS}\\b`);
  const wordCount = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join("|")})\\s+${COUNT_NOUNS}\\b`);
  const trailingX = /\bx\s*(\d{1,3})\b|\b(\d{1,3})\s*x\b/;
  const digitMatch = text.match(digitCount);
  const wordMatch = text.match(wordCount);
  const xMatch = text.match(trailingX);
  if (digitMatch) {
    count = Number(digitMatch[1]);
    text = text.replace(digitMatch[0], " ");
  } else if (wordMatch) {
    count = NUMBER_WORDS[wordMatch[1]] ?? null;
    text = text.replace(wordMatch[0], " ");
  } else if (xMatch) {
    count = Number(xMatch[1] || xMatch[2]);
    text = text.replace(xMatch[0], " ");
  }

  const targets = [...ranged.numbers];
  for (const match of Array.from(text.matchAll(/\b(\d{1,5})\b/g))) {
    const value = Number(match[1]);
    if (value > 0 && !targets.includes(value)) targets.push(value);
  }

  const edity = EDIT_WORDS.test(lower);
  let lever: ConceptBoardLever;
  if (!targets.length) lever = "new";
  else if (edity && (count == null || count === 1)) lever = "edit";
  else lever = "range";

  const countExplicit = count != null;
  let resolved = count ?? (lever === "edit" ? 1 : CONCEPT_BOARD_DEFAULT_COUNT);
  resolved = Math.min(CONCEPT_BOARD_MAX_PER_LINE, Math.max(1, Math.round(resolved)));
  if (lever === "edit") resolved = 1;
  return { lever, targets, count: resolved, countExplicit };
}

export function conceptBoardBrandLabel(shop: string | null | undefined): string {
  const domain = String(shop || "").toLowerCase();
  if (domain.startsWith("h7epay-gh") || domain.startsWith("petstage")) return "petposterous";
  return domain.replace(/\.myshopify\.com$/, "") || "brand";
}

export function conceptNumbersLabel(numbers: number[]): string {
  if (!numbers.length) return "";
  const sorted = [...numbers].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let index = 1; index <= sorted.length; index++) {
    const value = sorted[index];
    if (value === prev + 1) {
      prev = value;
      continue;
    }
    parts.push(start === prev ? String(start) : `${start}–${prev}`);
    start = value;
    prev = value;
  }
  return parts.join(", ");
}
