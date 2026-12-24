/**
 * Research grounding — competitor / market / buyer-language lanes.
 *
 * Two guardrails, both enforced here and asserted in research.test.ts:
 *
 * 1. APPROVAL GATE. The runner can only reach domains whose source row is
 *    `approved`. The allowlist handed to Anthropic's web_search tool is built
 *    from approved rows alone; proposed and removed rows never enter it, and an
 *    empty allowlist refuses to run rather than searching the open web.
 *    Source proposal is a text-only call — nothing is fetched to propose.
 *
 * 2. SCRUBBER. Competitor and market research keeps patterns only: format,
 *    subject (≤4 words), has-words, count. Titles, slogans, wording and image
 *    descriptions are dropped before anything is stored or shown to the writer.
 *    Buyer-language research (how buyers talk) keeps text + URL, because that is
 *    the point of it — it is never a competitor's design.
 */
import { catalogueDraftCostUsd } from "@shared/catalogueBulkImport";
import { formatSlug, type ConceptBoardRecordKind, type ConceptBoardSourceKind } from "@shared/conceptBoard";
import {
  runConceptEngine,
  takeConceptEngineUsage,
  type ConceptEngine,
  type ConceptEngineTool,
  type ConceptUserContent,
} from "../concept-engine";
import { ensureFormats, formatMenuMarkdown, formatsWithHitRates, matchFormat } from "./formats";
import {
  approvedSources,
  finishResearchRun,
  heartbeatResearchRun,
  insertFormats,
  insertResearchRecords,
  listResearchRecords,
  normaliseDomain,
  upsertSource,
  type FormatRow,
  type ResearchRunRow,
  type SourceRow,
} from "./store";

/** Anthropic bills web search per request on top of tokens. */
export const WEB_SEARCH_USD = 0.01;
export const RESEARCH_MAX_SEARCHES = 8;
const RESEARCH_TIMEOUT_MS = 240_000;
const PROPOSE_TIMEOUT_MS = 60_000;

export class ResearchGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchGateError";
  }
}

// ── Allowlist ────────────────────────────────────────────────────────────────

/**
 * The hard allowlist. Only `approved` rows contribute; anything else is
 * ignored even if the caller passed it. Throws when nothing is approved.
 */
export function buildAllowlist(sources: Array<Pick<SourceRow, "domain" | "status">>, maxUses = RESEARCH_MAX_SEARCHES): { domains: string[]; tool: ConceptEngineTool } {
  const domains = Array.from(
    new Set(
      sources
        .filter((row) => row.status === "approved")
        .map((row) => normaliseDomain(row.domain))
        .filter(Boolean),
    ),
  ).sort();
  if (!domains.length) throw new ResearchGateError("No approved sources. Approve at least one domain before running research.");
  return {
    domains,
    tool: { type: "web_search_20250305", name: "web_search", max_uses: maxUses, allowed_domains: domains },
  };
}

// ── Source proposal (text only, nothing fetched) ─────────────────────────────

type ProposedSource = { domain: string; label: string; reason: string };

const PROPOSE_SYSTEM = [
  "You suggest websites an operator could approve as research sources for a print-on-demand pet humour brand.",
  "You do not browse. Suggest from knowledge only. Return JSON only: {\"sources\": [{\"domain\": string, \"label\": string, \"reason\": string}]}.",
  "domain is a bare host (e.g. example.com). label ≤ 6 words. reason ≤ 20 words, why this site shows what sells or how buyers talk.",
  "kinds: competitor = stores selling pet humour apparel; market = marketplaces with best-seller rankings; buyer_language = places buyers talk (forums, review sites, communities).",
  "Suggest 4 to 8. Only real, well-known sites. No social login walls.",
].join("\n");

const PROPOSE_ENGINE: ConceptEngine<ProposedSource> = {
  id: "concept-board-propose-sources",
  logTag: "[concept-board:sources]",
  noun: "Source finder",
  system: PROPOSE_SYSTEM,
  maxTokens: 1200,
  parse(raw: unknown) {
    const list = (raw as { sources?: unknown })?.sources;
    if (!Array.isArray(list)) return null;
    const rows = list
      .map((item) => {
        const row = item as Record<string, unknown>;
        const domain = normaliseDomain(String(row?.domain || ""));
        if (!domain) return null;
        return { domain, label: String(row?.label || "").trim().slice(0, 120), reason: String(row?.reason || "").trim().slice(0, 400) };
      })
      .filter((row): row is ProposedSource => Boolean(row));
    return rows.length ? rows.slice(0, 8) : null;
  },
};

export async function proposeSources(
  brand: string,
  kind: ConceptBoardSourceKind,
  hint: string,
  run: typeof runConceptEngine = runConceptEngine,
): Promise<{ sources: SourceRow[]; costUsd: number | null }> {
  const rows = await run(
    PROPOSE_ENGINE,
    `Kind: ${kind}. Brand niche: funny pet apparel (dogs, cats), Australia-first with US buyers.${hint ? ` Operator hint: ${hint.slice(0, 300)}` : ""}`,
    PROPOSE_TIMEOUT_MS,
  );
  const usage = takeConceptEngineUsage();
  const saved: SourceRow[] = [];
  for (const row of rows) {
    const inserted = await upsertSource({ brand, kind, domain: row.domain, label: row.label, reason: row.reason, status: "proposed", addedBy: "board" });
    if (inserted) saved.push(inserted);
  }
  return { sources: saved, costUsd: usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null };
}

// ── Scrubber ─────────────────────────────────────────────────────────────────

const QUOTE_RE = /["“”„‟«»]|\b(reads|says|text:|slogan|caption|titled|title:)\b/i;

export type ScrubbedRecord = {
  kind: ConceptBoardRecordKind;
  formatId: string | null;
  /** New format name the researcher wants proposed (board origin). */
  proposedFormat: { name: string; description: string } | null;
  subject: string;
  text: string;
  hasWords: boolean | null;
  count: number;
  note: string;
  url: string | null;
};

/** Up to four words, no quotes or punctuation beyond hyphen and apostrophe. */
export function scrubSubject(raw: unknown): string {
  return String(raw || "")
    .replace(/["“”„‟«»]/g, "")
    .replace(/[^A-Za-z0-9' -]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
    .join(" ")
    .slice(0, 48);
}

/** Drops any sentence that quotes or reports wording. */
export function scrubNote(raw: unknown): string {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.;])\s+/)
    .filter((sentence) => sentence && !QUOTE_RE.test(sentence))
    .join(" ")
    .trim()
    .slice(0, 240);
}

type RawObservation = {
  format?: unknown;
  newFormatDescription?: unknown;
  subject?: unknown;
  hasWords?: unknown;
  count?: unknown;
  note?: unknown;
  text?: unknown;
  url?: unknown;
  kind?: unknown;
};

/**
 * Competitor/market: patterns only — `text` is always emptied and `url` dropped.
 * Buyer language: text + url survive; still no competitor-style subject/format.
 */
export function scrubResearchOutput(kind: ConceptBoardSourceKind, raw: RawObservation[], formats: FormatRow[]): ScrubbedRecord[] {
  const out: ScrubbedRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    if (kind === "buyer_language") {
      const text = String(item.text || "").replace(/\s+/g, " ").trim().slice(0, 240);
      if (!text) continue;
      const recordKind: ConceptBoardRecordKind = String(item.kind || "") === "story" ? "story" : "saying";
      const url = String(item.url || "").trim();
      out.push({
        kind: recordKind,
        formatId: null,
        proposedFormat: null,
        subject: "",
        text,
        hasWords: null,
        count: Math.max(1, Math.round(Number(item.count) || 1)),
        note: "",
        url: /^https?:\/\//i.test(url) ? url.slice(0, 500) : null,
      });
      continue;
    }
    const formatName = String(item.format || "").trim();
    const matched = matchFormat(formats, formatName);
    const subject = scrubSubject(item.subject);
    const count = Math.max(1, Math.round(Number(item.count) || 1));
    const hasWords = typeof item.hasWords === "boolean" ? item.hasWords : null;
    const proposedFormat = !matched && formatName && formatSlug(formatName)
      ? { name: formatName.slice(0, 60), description: scrubNote(item.newFormatDescription).slice(0, 160) }
      : null;
    if (!matched && !proposedFormat) continue;
    out.push({
      kind: "format_observation",
      formatId: matched?.id ?? null,
      proposedFormat,
      subject,
      text: "",
      hasWords,
      count,
      note: scrubNote(item.note),
      url: null,
    });
    if (subject) {
      out.push({ kind: "subject_observation", formatId: matched?.id ?? null, proposedFormat: null, subject, text: "", hasWords, count, note: "", url: null });
    }
  }
  return out;
}

/** Summaries are shown to the operator and the writer: no quoted wording survives. */
export function scrubSummary(raw: unknown): string {
  return scrubNote(raw).slice(0, 2000);
}

// ── Runner ───────────────────────────────────────────────────────────────────

type ResearchReply = { observations?: RawObservation[]; sayings?: RawObservation[]; summary?: unknown };

function researchSystem(kind: ConceptBoardSourceKind, formatMenu: string): string {
  if (kind === "buyer_language") {
    return [
      "You research how pet owners actually talk, using ONLY the web_search tool. Every search result you use must come from the allowed sites; never cite anything else.",
      "Collect real sayings, running jokes, complaints and small stories pet owners tell (dog/cat behaviour, routines, bargains with the pet, identity lines like 'dog mum').",
      "Return JSON only: {\"sayings\": [{\"kind\": \"saying\"|\"story\", \"text\": string, \"url\": string}], \"summary\": string}.",
      "text ≤ 30 words, in the buyer's own words. 10 to 30 items. summary ≤ 120 words on recurring themes.",
      "Never record product titles, shirt slogans or designs — only how buyers speak.",
    ].join("\n");
  }
  return [
    `You research what sells in funny pet apparel, using ONLY the web_search tool. Search the allowed ${kind === "competitor" ? "stores" : "marketplaces"} for their best-seller / most-popular / top-rated pages.`,
    "Record PATTERNS ONLY. For each best-seller you can see: the joke FORMAT (pick from the menu by slug; if none fits, give a short new format name and a one-line description), the SUBJECT in at most four words (e.g. 'dachshund on couch'), whether it HAS WORDS, and how many listings share that pattern.",
    "NEVER copy or paraphrase a title, slogan, caption or the text on a design. NEVER describe a specific design's picture. The note field is for the pattern (e.g. 'mostly single breed, muted palette'), never wording.",
    "Return JSON only: {\"observations\": [{\"format\": string, \"newFormatDescription\"?: string, \"subject\": string, \"hasWords\": boolean, \"count\": number, \"note\"?: string}], \"summary\": string}.",
    "Aim for 15 to 40 observations covering as many listings as you can see. summary ≤ 120 words on which formats and subjects dominate.",
    "Format menu:",
    formatMenu,
  ].join("\n");
}

export type ResearchRunDeps = {
  run?: typeof runConceptEngine;
  heartbeat?: (id: string) => Promise<void>;
  log?: (...args: unknown[]) => void;
};

/** One queued run end to end. Throws ResearchGateError when the brand has no approved sources for the lane. */
export async function processResearchRun(run: ResearchRunRow, deps: ResearchRunDeps = {}): Promise<void> {
  const execute = deps.run ?? runConceptEngine;
  const log = deps.log ?? console.log;
  const kind = run.kind as ConceptBoardSourceKind;
  try {
    let sources = await approvedSources(run.brand, kind);
    const wanted = Array.isArray(run.sourceIds) ? run.sourceIds : [];
    if (wanted.length) sources = sources.filter((row) => wanted.includes(row.id));
    const { domains, tool } = buildAllowlist(sources);
    const formats = await ensureFormats(run.brand);
    const views = await formatsWithHitRates(run.brand);
    const engine: ConceptEngine<ResearchReply> = {
      id: `concept-board-research-${kind}`,
      logTag: `[concept-board:research:${kind}]`,
      noun: "Researcher",
      system: researchSystem(kind, formatMenuMarkdown(views)),
      maxTokens: 6000,
      tools: [tool],
      parse(raw: unknown) {
        if (!raw || typeof raw !== "object") return null;
        const obj = raw as ResearchReply;
        if (!Array.isArray(obj.observations) && !Array.isArray(obj.sayings)) return null;
        return [obj];
      },
    };
    const pulse = setInterval(() => void (deps.heartbeat ?? heartbeatResearchRun)(run.id), 20_000);
    let reply: ResearchReply;
    try {
      const content: ConceptUserContent = `Allowed sites: ${domains.join(", ")}. Run the research now and return the JSON.`;
      [reply] = await execute(engine, content, RESEARCH_TIMEOUT_MS);
    } finally {
      clearInterval(pulse);
    }
    const usage = takeConceptEngineUsage();
    const searches = usage?.usage.server_tool_use?.web_search_requests || 0;
    const tokenCost = usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null;
    const costUsd = tokenCost == null ? (searches ? searches * WEB_SEARCH_USD : null) : tokenCost + searches * WEB_SEARCH_USD;

    const rawRows = kind === "buyer_language" ? reply.sayings || [] : reply.observations || [];
    const scrubbed = scrubResearchOutput(kind, rawRows, formats);
    // New formats the researcher named land as proposals for the operator.
    const proposals = new Map<string, { name: string; description: string }>();
    for (const row of scrubbed) if (row.proposedFormat) proposals.set(formatSlug(row.proposedFormat.name), row.proposedFormat);
    const inserted = proposals.size
      ? await insertFormats(Array.from(proposals.entries()).map(([slug, row]) => ({ brand: run.brand, slug, name: row.name, description: row.description, status: "proposed" as const, origin: "board" as const })))
      : [];
    const freshFormats = [...formats, ...inserted];
    const records = scrubbed.map((row) => ({
      brand: run.brand,
      runId: run.id,
      sourceId: sources.length === 1 ? sources[0].id : null,
      kind: row.kind,
      formatId: row.formatId ?? (row.proposedFormat ? matchFormat(freshFormats, row.proposedFormat.name)?.id ?? null : null),
      subject: row.subject,
      text: row.text,
      hasWords: row.hasWords,
      count: row.count,
      note: row.note,
      url: row.url,
    }));
    await insertResearchRecords(records);
    const observed = records.filter((row) => row.kind === "format_observation").reduce((sum, row) => sum + row.count, 0)
      + records.filter((row) => row.kind === "saying" || row.kind === "story").length;
    await finishResearchRun(run.id, { status: "done", summary: scrubSummary(reply.summary), observed, searches, costUsd });
    log(`[concept-board:research] ${kind} run ${run.id} done: ${records.length} records, ${searches} searches, $${(costUsd ?? 0).toFixed(4)}`);
  } catch (err) {
    const message = String((err as Error)?.message || err).slice(0, 500);
    await finishResearchRun(run.id, { status: "failed", error: message });
    log(`[concept-board:research] ${kind} run ${run.id} failed: ${message}`);
  }
}

// ── Grounding for the writer / scorer ────────────────────────────────────────

/** Patterns only: format track record, recurring subjects, and buyer sayings. */
export async function researchGroundingMarkdown(brand: string): Promise<{ markdown: string; sayings: Array<{ id: string; text: string }> }> {
  const views = await formatsWithHitRates(brand);
  const subjects = await listResearchRecords(brand, "subject_observation", 300);
  const sayingRows = await listResearchRecords(brand, "saying", 60);
  const storyRows = await listResearchRecords(brand, "story", 30);
  const subjectTally = new Map<string, number>();
  for (const row of subjects) {
    const key = row.subject.toLowerCase();
    if (!key) continue;
    subjectTally.set(key, (subjectTally.get(key) || 0) + row.count);
  }
  const topSubjects = Array.from(subjectTally.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15);
  const lines: string[] = [];
  const menu = formatMenuMarkdown(views);
  if (menu) lines.push("Formats (use the slug):", menu);
  if (topSubjects.length) lines.push("", "Subjects that recur among niche best-sellers:", ...topSubjects.map(([subject, count]) => `- ${subject} (${count})`));
  const sayings = [...sayingRows, ...storyRows].map((row) => ({ id: row.id, text: row.text })).filter((row) => row.text);
  if (sayings.length) lines.push("", "How buyers talk (real sayings and stories; a design may lean on one):", ...sayings.slice(0, 40).map((row) => `- ${row.text}`));
  return { markdown: lines.join("\n"), sayings };
}

export function researchKinds(): ConceptBoardSourceKind[] {
  return ["competitor", "market", "buyer_language"];
}
