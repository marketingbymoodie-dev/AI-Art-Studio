/**
 * Taste file: per-brand house rules the writer always obeys.
 *
 * Rules are DB rows. The board PROPOSES rules from repeated signals; the
 * operator APPROVES them. A proposal needs at least MIN_SIGNALS distinct pieces
 * of evidence (feedback lines, verdicts on numbered concepts, or sold designs),
 * so one comment never becomes law. Only approved rows reach the writer.
 */
import { and, desc, eq } from "drizzle-orm";
import { conceptBoardTasteRules } from "@shared/schema";
import { catalogueDraftCostUsd } from "@shared/catalogueBulkImport";
import { db, pool } from "../db";
import { runConceptEngine, takeConceptEngineUsage, type ConceptEngine } from "../concept-engine";

export type TasteRuleRow = typeof conceptBoardTasteRules.$inferSelect;
export type TasteRuleStatus = "proposed" | "approved" | "rejected";

export const TASTE_MIN_SIGNALS = 3;
export const TASTE_MAX_RULES = 40;
const PROPOSE_TIMEOUT_MS = 90_000;

export async function listTasteRules(brand: string): Promise<TasteRuleRow[]> {
  return db.select().from(conceptBoardTasteRules).where(eq(conceptBoardTasteRules.brand, brand)).orderBy(desc(conceptBoardTasteRules.updatedAt));
}

export async function approvedTasteMarkdown(brand: string): Promise<string> {
  const rows = await db
    .select({ text: conceptBoardTasteRules.text })
    .from(conceptBoardTasteRules)
    .where(and(eq(conceptBoardTasteRules.brand, brand), eq(conceptBoardTasteRules.status, "approved")))
    .orderBy(desc(conceptBoardTasteRules.updatedAt))
    .limit(TASTE_MAX_RULES);
  return rows.map((row) => `- ${row.text}`).join("\n");
}

/** Operator-written rule: approved straight away (the operator is the approver). */
export async function addOperatorRule(brand: string, text: string): Promise<TasteRuleRow> {
  const clean = normaliseRuleText(text);
  if (!clean) throw new Error("Write the rule first.");
  const [row] = await db
    .insert(conceptBoardTasteRules)
    .values({ brand, text: clean, status: "approved", source: "operator", signals: [], signalCount: 0, decidedAt: new Date() })
    .returning();
  return row;
}

export async function decideTasteRule(brand: string, id: string, status: "approved" | "rejected"): Promise<boolean> {
  const result = await pool.query(
    `UPDATE concept_board_taste_rules SET status = $3, decided_at = now(), updated_at = now() WHERE brand = $1 AND id = $2`,
    [brand, id, status],
  );
  return (result.rowCount || 0) > 0;
}

export async function deleteTasteRule(brand: string, id: string): Promise<boolean> {
  const result = await pool.query(`DELETE FROM concept_board_taste_rules WHERE brand = $1 AND id = $2`, [brand, id]);
  return (result.rowCount || 0) > 0;
}

export function normaliseRuleText(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().replace(/^[-•*]\s*/, "").slice(0, 200);
}

function ruleKey(text: string): string {
  return normaliseRuleText(text).toLowerCase().replace(/[^a-z0-9 ]/g, "");
}

// ── Proposals ─────────────────────────────────────────────────────────────────

export type TasteEvidence = {
  /** Finished feedback lines with the verdicts on what they produced. */
  lines: Array<{ id: string; text: string; lever: string; produced: number[]; approved: number[]; duds: number[]; sent: number[] }>;
  /** Own catalogue designs with sales, as seed evidence. */
  sellers: Array<{ id: string; title: string; species: string; humour: string; style: string; sales: number }>;
  existing: string[];
};

export type TasteProposal = { text: string; signals: string[] };

type RawProposal = { rule?: unknown; signals?: unknown };

export function buildProposeSystem(): string {
  return [
    "You distil HOUSE RULES for a pet-humour print brand's design board. Return only JSON.",
    "A rule is one sentence an art director can obey when writing briefs: a preference about subjects, humour register, composition, wording, colour, or things to avoid.",
    "Only propose a rule when the evidence repeats. Each rule must cite AT LEAST three distinct signals, each a feedback line id (L:<id>), a concept number verdict (A:<n> approved, D:<n> dud, S:<n> sent) or a sold design (SELL:<id>). Never cite the same signal twice in one rule. Never invent ids.",
    "Do not repeat or paraphrase EXISTING rules.",
    'Return {"proposals": [{"rule": string, "signals": string[]}]} with at most 6 proposals. An empty list is a fine answer.',
  ].join("\n");
}

export function buildProposeUser(evidence: TasteEvidence): string {
  const lines = evidence.lines.map((line) =>
    `L:${line.id} [${line.lever}] "${line.text}" → produced ${line.produced.join(",") || "none"}; approved ${line.approved.join(",") || "none"}; duds ${line.duds.join(",") || "none"}; sent ${line.sent.join(",") || "none"}`,
  );
  const sellers = evidence.sellers.map((seller) => `SELL:${seller.id} "${seller.title}" species=${seller.species} humour=${seller.humour} style=${seller.style} sales=${seller.sales}`);
  return [
    evidence.existing.length ? `EXISTING RULES:\n${evidence.existing.map((rule) => `- ${rule}`).join("\n")}` : "EXISTING RULES: none",
    `FEEDBACK LINES (newest last):\n${lines.join("\n") || "none"}`,
    `SOLD DESIGNS:\n${sellers.join("\n") || "none"}`,
  ].join("\n\n");
}

/** Keeps proposals whose cited signals really exist and number ≥ TASTE_MIN_SIGNALS once de-duplicated. */
export function filterProposals(raw: RawProposal[], evidence: TasteEvidence): TasteProposal[] {
  const valid = new Set<string>();
  for (const line of evidence.lines) {
    valid.add(`L:${line.id}`);
    line.approved.forEach((n) => valid.add(`A:${n}`));
    line.duds.forEach((n) => valid.add(`D:${n}`));
    line.sent.forEach((n) => valid.add(`S:${n}`));
  }
  for (const seller of evidence.sellers) valid.add(`SELL:${seller.id}`);
  const existing = new Set(evidence.existing.map(ruleKey));
  const seen = new Set<string>();
  const out: TasteProposal[] = [];
  for (const item of raw) {
    const text = normaliseRuleText(item?.rule);
    if (!text) continue;
    const key = ruleKey(text);
    if (!key || existing.has(key) || seen.has(key)) continue;
    const signals = Array.from(new Set((Array.isArray(item.signals) ? item.signals : []).map((s) => String(s || "").trim()).filter((s) => valid.has(s))));
    if (signals.length < TASTE_MIN_SIGNALS) continue;
    seen.add(key);
    out.push({ text, signals });
  }
  return out.slice(0, 6);
}

export async function gatherTasteEvidence(brand: string): Promise<TasteEvidence> {
  const feedback = await pool.query<{ id: string; text: string; lever: string; produced_numbers: number[] }>(
    `SELECT id, text, lever, produced_numbers FROM concept_board_feedback
     WHERE brand = $1 AND status IN ('done', 'cancelled') AND jsonb_array_length(produced_numbers) > 0
     ORDER BY created_at DESC LIMIT 60`,
    [brand],
  );
  const verdicts = await pool.query<{ number: number; status: string }>(
    `SELECT number, status FROM concept_board_concepts WHERE brand = $1 AND status IN ('approved', 'dud', 'sent')`,
    [brand],
  );
  const byNumber = new Map(verdicts.rows.map((row) => [Number(row.number), row.status]));
  const lines = feedback.rows.reverse().map((row) => {
    const produced = (row.produced_numbers || []).map(Number);
    return {
      id: row.id,
      text: row.text,
      lever: row.lever,
      produced,
      approved: produced.filter((n) => byNumber.get(n) === "approved"),
      duds: produced.filter((n) => byNumber.get(n) === "dud"),
      sent: produced.filter((n) => byNumber.get(n) === "sent"),
    };
  });
  const sellers = await pool.query<{ id: string; title: string | null; species: string; humour_operator: string; art_style: string; sales: string }>(
    `SELECT c.id, c.title, c.species, c.humour_operator, c.art_style, SUM(e.quantity) AS sales
     FROM design_candidates c
     JOIN design_products p ON p.job_id = c.id
     JOIN design_product_events e ON e.design_product_id = p.id AND e.event_type = 'sale'
     WHERE c.shop_domain = $1
     GROUP BY c.id ORDER BY sales DESC LIMIT 20`,
    [brand],
  ).catch(() => ({ rows: [] as Array<{ id: string; title: string | null; species: string; humour_operator: string; art_style: string; sales: string }> }));
  const existingRows = await listTasteRules(brand);
  return {
    lines,
    sellers: sellers.rows.map((row) => ({ id: row.id, title: row.title || "", species: row.species, humour: row.humour_operator, style: row.art_style, sales: Number(row.sales || 0) })),
    existing: existingRows.filter((row) => row.status !== "rejected").map((row) => row.text),
  };
}

const PROPOSE_ENGINE: ConceptEngine<RawProposal> = {
  id: "concept-board-taste",
  logTag: "[concept-board:taste]",
  noun: "Taste reader",
  system: buildProposeSystem(),
  maxTokens: 1500,
  parse(raw: unknown) {
    const obj = raw as { proposals?: unknown };
    const list = Array.isArray(obj?.proposals) ? obj.proposals : Array.isArray(raw) ? raw : [];
    return list.filter((item): item is RawProposal => Boolean(item && typeof item === "object"));
  },
};

/** Reads the session evidence, asks for rules, stores the ones with enough signals as `proposed`. */
export async function proposeTasteRules(brand: string): Promise<{ proposed: TasteRuleRow[]; considered: number; costUsd: number | null }> {
  const evidence = await gatherTasteEvidence(brand);
  const signalCount = evidence.lines.length + evidence.sellers.length;
  if (signalCount < TASTE_MIN_SIGNALS) {
    throw new Error(`Not enough evidence yet — ${signalCount} signal${signalCount === 1 ? "" : "s"}; the board needs at least ${TASTE_MIN_SIGNALS} finished lines or sold designs.`);
  }
  const raw = await runConceptEngine(PROPOSE_ENGINE, buildProposeUser(evidence), PROPOSE_TIMEOUT_MS).catch((err) => {
    // "No proposals" comes back as a validation failure from the engine; that is a fine answer.
    if (/validation|no options|empty/i.test(String((err as Error).message))) return [] as RawProposal[];
    throw err;
  });
  const usage = takeConceptEngineUsage();
  const kept = filterProposals(raw, evidence);
  const proposed: TasteRuleRow[] = [];
  for (const proposal of kept) {
    const [row] = await db
      .insert(conceptBoardTasteRules)
      .values({ brand, text: proposal.text, status: "proposed", source: "board", signals: proposal.signals, signalCount: proposal.signals.length })
      .returning();
    proposed.push(row);
  }
  return { proposed, considered: raw.length, costUsd: usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null };
}
