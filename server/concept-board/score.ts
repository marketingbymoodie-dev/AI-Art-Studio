/**
 * Sales-likelihood score (0–100) + real-saying pass + rights pass.
 *
 * Text only — the judge reads briefs, never pixels. Three parts are
 * deterministic (format track record, buyers-say, clean print); subject,
 * two-seconds, looks, story pull, saying class, rights and the owner's reason
 * line come from one batched Anthropic call per feedback line.
 *
 * Rubric (Heckman): format 30 / subject 20 / two seconds 15 / looks 15 /
 * buyers say 10 / clean 10. Reason line ≤16 words, no numbers, no shorthand.
 */
import { catalogueDraftCostUsd } from "@shared/catalogueBulkImport";
import {
  SCORE_MAX,
  buyersSayPoints,
  clampPart,
  cleanPrintPoints,
  reasonLineProblems,
  totalScore,
  type ConceptCraft,
  type ConceptRights,
  type ConceptSaying,
  type ConceptScoreParts,
} from "@shared/conceptBoard";
import { runConceptEngine, takeConceptEngineUsage, type ConceptEngine } from "../concept-engine";
import type { FormatView } from "./formats";
import type { ConceptRow } from "./store";

const SCORE_TIMEOUT_MS = 120_000;

export type ScoreInput = {
  concepts: ConceptRow[];
  formats: FormatView[];
  /** Buyer-language records the saying pass may match against. */
  sayings: Array<{ id: string; text: string }>;
  /** Titles + words of concepts already approved or sent, for the "too close to existing" check. */
  existing: Array<{ number: number; title: string; exactWords: string }>;
  /** Patterns-only research markdown (formats, recurring subjects, sayings). */
  grounding?: string;
};

type Judged = {
  number: number;
  subject: number;
  twoSeconds: number;
  looks: number;
  storyPull: number;
  saying: ConceptSaying;
  sayingIndex: number | null;
  rightsFlag: boolean;
  rightsReasons: string[];
  tooClose: boolean;
  reason: string;
};

export type ScoredConcept = {
  id: string;
  number: number;
  score: number;
  breakdown: ConceptScoreParts & { storyPull: number; tooClose: boolean };
  why: string;
  saying: ConceptSaying;
  sayingRecordId: string | null;
  rights: ConceptRights;
};

const SAYING_VALUES: ConceptSaying[] = ["real", "stretch", "filler", "none"];

function judgeSystem(sayingCount: number, existingCount: number): string {
  return [
    "You judge t-shirt design briefs for a pet-humour print brand, predicting what sells. You never see images; judge the brief text. Return JSON only.",
    "For each brief return: {\"number\": int, \"subject\": 0-20, \"twoSeconds\": 0-15, \"looks\": 0-15, \"storyPull\": 0-10, \"saying\": \"real\"|\"stretch\"|\"filler\"|\"none\", \"sayingIndex\": int|null, \"rightsFlag\": boolean, \"rightsReasons\": string[], \"tooClose\": boolean, \"reason\": string}.",
    "subject (20): is this an animal/behaviour buyers already buy, as shown by the recurring-subjects list? Common subject = high; obscure = low.",
    "twoSeconds (15): does the joke land in two seconds on a shirt across a room? One scene, one beat = high; needs reading or explanation = low.",
    "looks (15): would a buyer wear it as a garment regardless of the joke? Clean silhouette, one or two subjects, minimal props = high; busy or cluttered = low.",
    "storyPull (10): when there is no saying, how much does the scene tell a small story the owner recognises? Only used when saying is \"none\".",
    `saying: if the design's words (exactWords) lean on a real thing pet owners say — ${sayingCount ? "match against the numbered BUYER SAYINGS list (sayingIndex = its number)" : "from your knowledge of pet-owner talk"} — \"real\"; a plausible riff on one = \"stretch\"; invented shirt-speak that nobody says = \"filler\"; no words at all = \"none\".`,
    "rightsFlag: true when the brief depends on a living person, a celebrity or estate likeness, a real logo or brand, a named film/TV/game character, or copies a known design. rightsReasons ≤ 3 short phrases.",
    `tooClose: true when the brief is a near-copy of one of the ${existingCount} EXISTING designs listed (same subject + same joke).`,
    "reason: ONE plain line for the brand owner, 16 words or fewer, in everyday words. No numbers, ranks, counts or design numbers. Never use scorer shorthand (unproven, twin, lighter proof, ring touch, off house style). Say what will help or hurt it on a rail of shirts.",
    "Return {\"judged\": [...]} with one entry per brief, in the order given.",
  ].join("\n");
}

function judgeUser(input: ScoreInput): string {
  const lines: string[] = [];
  const formatName = (id: string | null) => input.formats.find((row) => row.id === id)?.name || "unfiled";
  if (input.grounding?.trim()) lines.push("NICHE RESEARCH (patterns only):", input.grounding.trim(), "");
  lines.push("BRIEFS:");
  for (const concept of input.concepts) {
    const brief = concept.brief;
    lines.push(`#${concept.number} format="${formatName(concept.formatId)}" species="${brief.species}" words="${brief.exactWords}" garment=${brief.garment} title="${brief.title}" concept="${brief.concept}"`);
  }
  if (input.sayings.length) {
    lines.push("", "BUYER SAYINGS (real, from buyer-language research):");
    input.sayings.slice(0, 60).forEach((row, index) => lines.push(`${index + 1}. ${row.text}`));
  }
  if (input.existing.length) {
    lines.push("", "EXISTING designs (approved or sent):");
    for (const row of input.existing.slice(0, 80)) lines.push(`- #${row.number} "${row.title}" words="${row.exactWords}"`);
  }
  return lines.join("\n");
}

function parseJudged(raw: unknown): Judged[] | null {
  const list = (raw as { judged?: unknown })?.judged;
  if (!Array.isArray(list)) return null;
  const out: Judged[] = [];
  for (const item of list) {
    const row = item as Record<string, unknown>;
    const number = Math.round(Number(row?.number));
    if (!Number.isFinite(number)) continue;
    const saying = SAYING_VALUES.includes(row.saying as ConceptSaying) ? (row.saying as ConceptSaying) : "none";
    const index = Math.round(Number(row.sayingIndex));
    out.push({
      number,
      subject: clampPart(row.subject, SCORE_MAX.subject),
      twoSeconds: clampPart(row.twoSeconds, SCORE_MAX.twoSeconds),
      looks: clampPart(row.looks, SCORE_MAX.looks),
      storyPull: clampPart(row.storyPull, SCORE_MAX.buyersSay),
      saying,
      sayingIndex: Number.isFinite(index) && index > 0 ? index : null,
      rightsFlag: row.rightsFlag === true,
      rightsReasons: Array.isArray(row.rightsReasons) ? row.rightsReasons.map((reason) => String(reason ?? "").trim().slice(0, 80)).filter(Boolean).slice(0, 3) : [],
      tooClose: row.tooClose === true,
      reason: String(row.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
    });
  }
  return out.length ? out : null;
}

/** When the judge's line breaks a rule, say something true from the parts instead. */
export function fallbackReason(parts: ConceptScoreParts, saying: ConceptSaying, formatKnown: boolean): string {
  const good: string[] = [];
  const bad: string[] = [];
  if (formatKnown && parts.format >= 20) good.push("a joke format that already sells"); else if (formatKnown && parts.format < 10) bad.push("a format with little track record");
  if (parts.subject >= 14) good.push("an animal buyers already buy"); else if (parts.subject < 8) bad.push("an unusual subject");
  if (parts.twoSeconds >= 11) good.push("lands at a glance"); else if (parts.twoSeconds < 7) bad.push("needs a second look");
  if (parts.looks >= 11) good.push("wears well as a shirt"); else if (parts.looks < 7) bad.push("busy for a garment");
  if (saying === "real") good.push("words owners really say"); else if (saying === "filler") bad.push("invented shirt-speak");
  const positive = good.slice(0, 2).join(", ");
  const negative = bad.slice(0, 1).join("");
  if (positive && negative) return `Has ${positive}; held back by ${negative}.`;
  if (positive) return `Has ${positive}.`;
  if (negative) return `Held back by ${negative}.`;
  return "A fair bet; nothing pulls it up or down.";
}

/** Pure assembly from judge output + deterministic parts. Exported for tests. */
export function assembleScores(input: ScoreInput, judged: Judged[]): ScoredConcept[] {
  const out: ScoredConcept[] = [];
  for (const concept of input.concepts) {
    const judge = judged.find((row) => row.number === concept.number);
    if (!judge) continue;
    const format = input.formats.find((row) => row.id === concept.formatId);
    const craft = (concept.craft as ConceptCraft | null) ?? null;
    const parts: ConceptScoreParts = {
      format: format ? format.points : 15,
      subject: judge.subject,
      twoSeconds: judge.twoSeconds,
      looks: judge.looks,
      buyersSay: buyersSayPoints(judge.saying, judge.storyPull),
      clean: cleanPrintPoints(craft, concept.brief.exactWords),
    };
    const reason = reasonLineProblems(judge.reason).length ? fallbackReason(parts, judge.saying, Boolean(format)) : judge.reason;
    const sayingRecord = judge.sayingIndex != null ? input.sayings[judge.sayingIndex - 1] : undefined;
    const reasons = [...judge.rightsReasons];
    if (judge.tooClose) reasons.push("too close to an existing design");
    out.push({
      id: concept.id,
      number: concept.number,
      score: totalScore(parts),
      breakdown: { ...parts, storyPull: judge.storyPull, tooClose: judge.tooClose },
      why: reason,
      saying: judge.saying,
      sayingRecordId: judge.saying === "real" || judge.saying === "stretch" ? sayingRecord?.id ?? null : null,
      rights: { flag: judge.rightsFlag || judge.tooClose, reasons },
    });
  }
  return out;
}

/** One batched judge call. Returns the assembled scores and the call's cost; the caller stores them. */
export async function scoreConcepts(
  input: ScoreInput,
  run: typeof runConceptEngine = runConceptEngine,
): Promise<{ scored: ScoredConcept[]; costUsd: number | null }> {
  if (!input.concepts.length) return { scored: [], costUsd: null };
  const engine: ConceptEngine<Judged[]> = {
    id: "concept-board-score",
    logTag: "[concept-board:score]",
    noun: "Sales judge",
    system: judgeSystem(input.sayings.length, input.existing.length),
    maxTokens: Math.min(16_000, 300 + input.concepts.length * 220),
    parse(raw) {
      const judged = parseJudged(raw);
      return judged ? [judged] : null;
    },
  };
  const [judged] = await run(engine, judgeUser(input), SCORE_TIMEOUT_MS);
  const usage = takeConceptEngineUsage();
  return { scored: assembleScores(input, judged), costUsd: usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null };
}
