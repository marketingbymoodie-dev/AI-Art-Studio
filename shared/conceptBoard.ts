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

/** `dropped` is board-made (a failed craft check), never an operator verdict. */
export type ConceptBoardStatus = "working" | "approved" | "dud" | "sent" | "dropped";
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

/** `house` = the shared Petposterous apparel prompt; `structured` = the five-line board prompt. */
export type ConceptBoardPromptShape = "house" | "structured";

export type ConceptBoardSettingsView = {
  brand: string;
  brandLabel: string;
  model: string | null;
  quality: ConceptBoardQuality;
  promptShape: ConceptBoardPromptShape;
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

// ── Phase 2: formats, hit rate, lettering, prompt lint, scoring ──────────────

export type ConceptBoardSourceKind = "competitor" | "market" | "buyer_language";
export type ConceptBoardSourceStatus = "proposed" | "approved" | "removed";
export type ConceptBoardResearchKind = ConceptBoardSourceKind;
/** format_observation / subject_observation come from competitor + market sources; saying / story from buyer language. */
export type ConceptBoardRecordKind = "format_observation" | "subject_observation" | "saying" | "story";

export type ConceptBoardFormatStatus = "active" | "proposed" | "merged";

/** The starting taxonomy. Operators rename, merge and add; the writer proposes new names. */
export const STARTER_FORMATS: Array<{ slug: string; name: string; description: string }> = [
  { slug: "fake-one-star-review", name: "Fake one-star review", description: "A pet or situation reviewed one star, with a deadpan complaint." },
  { slug: "deadpan-single-pet-line", name: "Deadpan single-pet line", description: "One pet, one flat line of text that states the obvious truth." },
  { slug: "pet-scheming-freeze-frame", name: "Pet-scheming freeze-frame", description: "The moment a plan is caught mid-execution; the picture carries the joke." },
  { slug: "negotiation-caption", name: "Negotiation caption", description: "A pet and a person mid-bargain; the caption is the pet's terms." },
  { slug: "fake-product-label", name: "Fake product label", description: "Packaging, warning label or spec sheet for a pet behaviour." },
  { slug: "identity-statement", name: "Identity statement", description: "Words first: who the wearer is in the pet's eyes." },
  { slug: "wordless-scene", name: "Wordless scene", description: "No text. One readable scene with a visual punchline." },
];

export function formatSlug(name: string): string {
  return String(name || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** Own-data weight: w = n_own / (n_own + K). Zero own designs → pure niche prior. */
export const HIT_RATE_K = 10;
/** Neutral points when a format has no track record anywhere (unknown, not bad). */
export const FORMAT_NEUTRAL_POINTS = 15;
export const FORMAT_MAX_POINTS = 30;

export type FormatHitRate = {
  formatId: string;
  /** Best-sellers seen in this format across approved research runs. */
  nicheHits: number;
  /** All best-sellers observed (the denominator for every format). */
  nicheObserved: number;
  nicheRate: number | null;
  /** Own published designs in this format (board concepts that were sent and listed). */
  ownMade: number;
  /** Of those, how many have at least one sale. */
  ownHits: number;
  ownRate: number | null;
  /** Operator verdicts on board concepts in this format: approved+sent over approved+sent+dud. */
  approvalRate: number | null;
  approvalCount: number;
  /** Weight on own data, 0..1. */
  blendWeight: number;
  blendedRate: number | null;
};

/** Laplace-smoothed share of observed best-sellers. Null when nothing was observed. */
export function nicheHitRate(hits: number, observed: number, formatCount: number): number | null {
  if (observed <= 0) return null;
  return (hits + 1) / (observed + Math.max(1, formatCount));
}

export function blendWeight(ownMade: number, k: number = HIT_RATE_K): number {
  if (ownMade <= 0) return 0;
  return ownMade / (ownMade + k);
}

/** blended = w·own + (1−w)·niche. Whichever side is missing yields to the other. */
export function blendHitRate(args: { nicheRate: number | null; ownRate: number | null; ownMade: number; k?: number }): { weight: number; rate: number | null } {
  const weight = blendWeight(args.ownMade, args.k);
  if (args.ownRate == null && args.nicheRate == null) return { weight, rate: null };
  if (args.ownRate == null) return { weight, rate: args.nicheRate };
  if (args.nicheRate == null) return { weight, rate: args.ownRate };
  return { weight, rate: weight * args.ownRate + (1 - weight) * args.nicheRate };
}

/**
 * Format track record, 0–30. One hit counts at a third of its rate, two at two
 * thirds. The best format earns 30; others earn their share. No evidence at all
 * (no observations, no own designs) is unknown, not bad: the neutral 15.
 */
export function formatTrackPoints(rows: FormatHitRate[]): Map<string, number> {
  const adjusted = new Map<string, number | null>();
  for (const row of rows) {
    const hits = row.nicheHits + row.ownHits;
    const known = row.nicheObserved > 0 || row.ownMade > 0;
    if (!known || row.blendedRate == null) {
      adjusted.set(row.formatId, null);
      continue;
    }
    const factor = hits >= 3 ? 1 : hits === 2 ? 2 / 3 : hits === 1 ? 1 / 3 : 0;
    adjusted.set(row.formatId, row.blendedRate * factor);
  }
  const best = Math.max(0, ...Array.from(adjusted.values()).map((value) => value ?? 0));
  const out = new Map<string, number>();
  for (const [id, value] of Array.from(adjusted.entries())) {
    if (value == null) out.set(id, FORMAT_NEUTRAL_POINTS);
    else if (best <= 0) out.set(id, FORMAT_NEUTRAL_POINTS);
    else out.set(id, Math.round((FORMAT_MAX_POINTS * value) / best));
  }
  return out;
}

// ── Lettering (craft check) ──────────────────────────────────────────────────

/** Case, quote style and dash variants are display choices; everything else must match. */
export function normaliseLettering(text: string): string[] {
  return String(text || "")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s*\/\s*/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[^a-z0-9'&$%!?.-]+|[^a-z0-9'&$%!?.-]+$/g, ""))
    .map((word) => word.replace(/[.!?,;:]+$/g, ""))
    .filter(Boolean);
}

export type LetteringVerdict = {
  pass: boolean;
  expected: string[];
  read: string[];
  missing: string[];
  extra: string[];
  misspelled: string[];
};

/** `exactWords` is the source of truth: the spelling the operator typed is the right one. */
export function compareLettering(exactWords: string, readMain: string, readOtherMisspelled: string[] = []): LetteringVerdict {
  const expected = normaliseLettering(exactWords);
  const read = normaliseLettering(readMain);
  const remaining = [...read];
  const missing: string[] = [];
  for (const word of expected) {
    const index = remaining.indexOf(word);
    if (index === -1) missing.push(word);
    else remaining.splice(index, 1);
  }
  const extra = remaining;
  const misspelled = readOtherMisspelled.map((word) => String(word || "").trim()).filter(Boolean);
  // A missing word paired with an unexpected one is a misspelling, not two separate faults.
  const pass = missing.length === 0 && extra.length === 0 && misspelled.length === 0;
  return { pass, expected, read, missing, extra, misspelled };
}

/** "unravelling → U-N-R-A-V-E-L-L-I-N-G" for the redo prompt. */
export function spellOut(words: string): string {
  return normaliseLettering(words)
    .map((word) => `${word.toUpperCase()} = ${word.toUpperCase().split("").join("-")}`)
    .join("; ");
}

// ── Positive-only prompt lint ────────────────────────────────────────────────

const NEGATIVE_WORDS = /\b(do not|don'?t|never|avoid|without|must not|mustn'?t)\b/gi;

/** The banned negative instructions, in the order found. Empty when the text is positive-only. */
export function negativePhrasing(text: string): string[] {
  const found = String(text || "").match(NEGATIVE_WORDS) || [];
  return Array.from(new Set(found.map((word) => word.toLowerCase())));
}

// ── Scoring ──────────────────────────────────────────────────────────────────

export type ConceptScoreParts = {
  format: number;
  subject: number;
  twoSeconds: number;
  looks: number;
  buyersSay: number;
  clean: number;
};
export const SCORE_MAX: ConceptScoreParts = { format: 30, subject: 20, twoSeconds: 15, looks: 15, buyersSay: 10, clean: 10 };

export type ConceptSaying = "real" | "stretch" | "filler" | "none";
export type ConceptRights = { flag: boolean; reasons: string[]; clearedAt?: string | null };
export type ConceptCraft = {
  status: "pass" | "fail" | "skipped";
  attempts: number;
  readText: string;
  missing: string[];
  extra: string[];
  misspelled: string[];
  fix: string;
  costUsd: number | null;
};

export function clampPart(value: unknown, max: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.min(max, Math.max(0, n));
}

export function buyersSayPoints(saying: ConceptSaying, storyPull: number): number {
  if (saying === "real") return 10;
  if (saying === "stretch") return 5;
  if (saying === "filler") return 0;
  return clampPart(storyPull, SCORE_MAX.buyersSay);
}

export function cleanPrintPoints(craft: Pick<ConceptCraft, "status" | "fix"> | null | undefined, exactWords: string): number {
  if (!craft || craft.status === "skipped") return 7;
  if (craft.status === "fail") return 0;
  if (craft.fix) return 7;
  const words = normaliseLettering(exactWords).length;
  return words <= 6 ? 10 : 8;
}

export function totalScore(parts: ConceptScoreParts): number {
  return Math.min(100, parts.format + parts.subject + parts.twoSeconds + parts.looks + parts.buyersSay + parts.clean);
}

const REASON_SHORTHAND = /\b(unproven|twin|lighter proof|ring touch|off house style|calibration|scorer)\b/i;

/** The reason line is for the owner: 16 words or fewer, no ranks, counts or design numbers, no scorer shorthand. */
export function reasonLineProblems(line: string): string[] {
  const text = String(line || "").trim();
  const problems: string[] = [];
  if (!text) problems.push("empty");
  if (text.split(/\s+/).filter(Boolean).length > 16) problems.push("over 16 words");
  if (/#|\d/.test(text)) problems.push("contains a number");
  if (REASON_SHORTHAND.test(text)) problems.push("scorer shorthand");
  return problems;
}

export type TestFirstCandidate = {
  id: string;
  status: ConceptBoardStatus;
  score: number | null;
  formatId: string | null;
  saying: ConceptSaying | null;
  rights: ConceptRights | null;
};

/**
 * One best bet + the next nine, at most one per format. Only working or
 * approved concepts with a score; rights-flagged and filler never make the list.
 */
export function rankTestFirst<T extends TestFirstCandidate>(rows: T[], limit = 10): { picks: T[]; alsoStrong: T[] } {
  const eligible = rows
    .filter((row) => (row.status === "working" || row.status === "approved") && row.score != null)
    .filter((row) => !(row.rights?.flag && !row.rights.clearedAt))
    .filter((row) => row.saying !== "filler")
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const picks: T[] = [];
  const alsoStrong: T[] = [];
  const formatsSeen = new Set<string>();
  for (const row of eligible) {
    const key = row.formatId || `none:${row.id}`;
    if (picks.length < limit && !formatsSeen.has(key)) {
      picks.push(row);
      formatsSeen.add(key);
    } else if (alsoStrong.length < limit) {
      alsoStrong.push(row);
    }
  }
  return { picks, alsoStrong };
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
