/**
 * Concept Board rows. Approve / dud / un-approve are status writes only — no
 * provider is ever called from here.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type {
  ConceptBoardBrief,
  ConceptBoardPromptShape,
  ConceptBoardQuality,
  ConceptBoardRecordKind,
  ConceptBoardSourceKind,
  ConceptBoardStatus,
  ConceptCraft,
  ConceptRights,
  ConceptSaying,
  ConceptScoreParts,
} from "@shared/conceptBoard";
import {
  conceptBoardConcepts,
  conceptBoardFamilies,
  conceptBoardFeedback,
  conceptBoardFormats,
  conceptBoardResearchRecords,
  conceptBoardResearchRuns,
  conceptBoardSettings,
  conceptBoardSources,
} from "@shared/schema";
import { db, pool } from "../db";

export type ConceptRow = typeof conceptBoardConcepts.$inferSelect;
export type FamilyRow = typeof conceptBoardFamilies.$inferSelect;
export type FeedbackRow = typeof conceptBoardFeedback.$inferSelect;
export type SettingsRow = typeof conceptBoardSettings.$inferSelect;
export type SourceRow = typeof conceptBoardSources.$inferSelect;
export type ResearchRunRow = typeof conceptBoardResearchRuns.$inferSelect;
export type ResearchRecordRow = typeof conceptBoardResearchRecords.$inferSelect;
export type FormatRow = typeof conceptBoardFormats.$inferSelect;

export async function readSettings(brand: string): Promise<SettingsRow | null> {
  const [row] = await db.select().from(conceptBoardSettings).where(eq(conceptBoardSettings.brand, brand)).limit(1);
  return row ?? null;
}

export async function saveSettings(
  brand: string,
  patch: { model?: string | null; quality?: ConceptBoardQuality | null; promptShape?: ConceptBoardPromptShape | null },
): Promise<SettingsRow> {
  const now = new Date();
  const [row] = await db
    .insert(conceptBoardSettings)
    .values({ brand, model: patch.model ?? null, quality: patch.quality ?? null, promptShape: patch.promptShape ?? null, updatedAt: now })
    .onConflictDoUpdate({
      target: conceptBoardSettings.brand,
      set: {
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.quality !== undefined ? { quality: patch.quality } : {}),
        ...(patch.promptShape !== undefined ? { promptShape: patch.promptShape } : {}),
        updatedAt: now,
      },
    })
    .returning();
  return row;
}

/** Next board number for the brand. Atomic; numbers are never reused. */
export async function allocateNumber(brand: string): Promise<number> {
  const result = await pool.query<{ next_number: number }>(
    `INSERT INTO concept_board_settings (brand, next_number, updated_at)
     VALUES ($1, 2, now())
     ON CONFLICT (brand) DO UPDATE SET next_number = concept_board_settings.next_number + 1, updated_at = now()
     RETURNING next_number`,
    [brand],
  );
  return Number(result.rows[0].next_number) - 1;
}

export async function createFamily(brand: string, name: string, feedbackId: string | null): Promise<FamilyRow> {
  const [row] = await db.insert(conceptBoardFamilies).values({ brand, name: name.slice(0, 80), feedbackId }).returning();
  return row;
}

export async function listFamilies(brand: string): Promise<FamilyRow[]> {
  return db.select().from(conceptBoardFamilies).where(eq(conceptBoardFamilies.brand, brand)).orderBy(asc(conceptBoardFamilies.createdAt));
}

export async function listConcepts(brand: string): Promise<ConceptRow[]> {
  return db.select().from(conceptBoardConcepts).where(eq(conceptBoardConcepts.brand, brand)).orderBy(asc(conceptBoardConcepts.number));
}

export async function conceptsByNumber(brand: string, numbers: number[]): Promise<ConceptRow[]> {
  if (!numbers.length) return [];
  return db.select().from(conceptBoardConcepts).where(and(eq(conceptBoardConcepts.brand, brand), inArray(conceptBoardConcepts.number, numbers)));
}

export async function conceptsById(brand: string, ids: string[]): Promise<ConceptRow[]> {
  if (!ids.length) return [];
  return db.select().from(conceptBoardConcepts).where(and(eq(conceptBoardConcepts.brand, brand), inArray(conceptBoardConcepts.id, ids)));
}

export async function insertConcept(values: {
  brand: string;
  number: number;
  familyId: string;
  parentId: string | null;
  feedbackId: string | null;
  brief: ConceptBoardBrief;
  tags: string[];
  artworkPath: string;
  thumbPath: string;
  model: string;
  quality: string;
  size: string | null;
  transparent: boolean | null;
  usage: unknown;
  costUsd: number | null;
  durationMs: number;
  formatId?: string | null;
  craft?: ConceptCraft | null;
  /** `dropped` + dropReason for a concept the board rejected itself (failed craft check). */
  status?: ConceptBoardStatus;
  dropReason?: string | null;
}): Promise<ConceptRow> {
  const [row] = await db.insert(conceptBoardConcepts).values({
    ...values,
    status: values.status ?? "working",
    costUsd: values.costUsd != null ? values.costUsd.toFixed(6) : null,
  }).returning();
  return row;
}

/** End-of-line score pass result. Rights `clearedAt` is preserved when the operator already cleared it. */
export async function saveConceptScore(id: string, score: {
  score: number;
  breakdown: ConceptScoreParts & { storyPull?: number };
  why: string;
  saying: ConceptSaying;
  sayingRecordId: string | null;
  rights: ConceptRights;
}): Promise<void> {
  await pool.query(
    `UPDATE concept_board_concepts
     SET score = $2, score_breakdown = $3::jsonb, score_why = $4, scored_at = now(),
         saying = $5, saying_record_id = $6,
         rights = CASE WHEN rights IS NOT NULL AND rights->>'clearedAt' IS NOT NULL
                       THEN jsonb_set($7::jsonb, '{clearedAt}', rights->'clearedAt')
                       ELSE $7::jsonb END,
         updated_at = now()
     WHERE id = $1`,
    [id, score.score, JSON.stringify(score.breakdown), score.why.slice(0, 200), score.saying, score.sayingRecordId, JSON.stringify(score.rights)],
  );
}

/** Operator override: the rights flag stays visible but no longer blocks Test these first. */
export async function clearConceptRights(brand: string, id: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE concept_board_concepts
     SET rights = jsonb_set(COALESCE(rights, '{"flag":false,"reasons":[]}'::jsonb), '{clearedAt}', to_jsonb(now()::text)), updated_at = now()
     WHERE brand = $1 AND id = $2`,
    [brand, id],
  );
  return (result.rowCount || 0) > 0;
}

/** Concepts in the brand that still need a score (working/approved/sent, never dropped). */
export async function unscoredConcepts(brand: string, limit = 50): Promise<ConceptRow[]> {
  const result = await pool.query<{ id: string }>(
    `SELECT id FROM concept_board_concepts
     WHERE brand = $1 AND scored_at IS NULL AND status IN ('working','approved','sent','dud')
     ORDER BY number LIMIT $2`,
    [brand, limit],
  );
  return conceptsById(brand, result.rows.map((row) => row.id));
}

/** Status writes only. Sent rows keep their status (the send lane owns them); dropped rows are the board's call and stay dropped. */
export async function setConceptStatus(brand: string, ids: string[], status: Exclude<ConceptBoardStatus, "sent" | "dropped">): Promise<number> {
  if (!ids.length) return 0;
  const result = await pool.query(
    `UPDATE concept_board_concepts SET status = $3, updated_at = now()
     WHERE brand = $1 AND id = ANY($2::text[]) AND status NOT IN ('sent', 'dropped') AND send_status IS DISTINCT FROM 'running'`,
    [brand, ids, status],
  );
  return result.rowCount || 0;
}

export async function markViewed(brand: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await pool.query(
    `UPDATE concept_board_concepts SET viewed_at = now() WHERE brand = $1 AND id = ANY($2::text[]) AND viewed_at IS NULL`,
    [brand, ids],
  );
}

/** Only approved rows queue for the premium re-render. Returns the ids actually queued. */
export async function queueSend(brand: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const result = await pool.query<{ id: string }>(
    `UPDATE concept_board_concepts
     SET send_status = 'queued', send_error = NULL, send_attempts = 0, updated_at = now()
     WHERE brand = $1 AND id = ANY($2::text[]) AND status = 'approved'
       AND (send_status IS NULL OR send_status = 'failed')
     RETURNING id`,
    [brand, ids],
  );
  return result.rows.map((row) => row.id);
}

export async function claimNextSend(): Promise<ConceptRow | null> {
  const result = await pool.query<{ id: string }>(`
    WITH next AS (
      SELECT id FROM concept_board_concepts
      WHERE send_status = 'queued'
      ORDER BY updated_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE concept_board_concepts AS c
    SET send_status = 'running', send_attempts = c.send_attempts + 1, updated_at = now()
    FROM next WHERE c.id = next.id
    RETURNING c.id
  `);
  const id = result.rows[0]?.id;
  if (!id) return null;
  const [row] = await db.select().from(conceptBoardConcepts).where(eq(conceptBoardConcepts.id, id)).limit(1);
  return row ?? null;
}

export async function finishSend(id: string, outcome: { candidateId: string } | { error: string; requeue: boolean }): Promise<void> {
  if ("candidateId" in outcome) {
    await pool.query(
      `UPDATE concept_board_concepts
       SET send_status = 'sent', status = 'sent', candidate_id = $2, sent_at = now(), send_error = NULL, updated_at = now()
       WHERE id = $1`,
      [id, outcome.candidateId],
    );
    return;
  }
  await pool.query(
    `UPDATE concept_board_concepts
     SET send_status = $2, send_error = $3, updated_at = now()
     WHERE id = $1`,
    [id, outcome.requeue ? "queued" : "failed", outcome.error.slice(0, 500)],
  );
}

export async function heartbeatSend(id: string): Promise<void> {
  await pool.query(`UPDATE concept_board_concepts SET updated_at = now() WHERE id = $1 AND send_status = 'running'`, [id]);
}

// ── Feedback queue / log ─────────────────────────────────────────────────────

export async function enqueueFeedback(values: {
  brand: string;
  text: string;
  lever: string;
  targets: number[];
  requestedCount: number;
  seedCandidateIds: string[];
  referenceUrl?: string | null;
}): Promise<FeedbackRow> {
  const [row] = await db.insert(conceptBoardFeedback).values(values).returning();
  return row;
}

/** Plain-text style traits extracted from the line's reference URL. Never the image. */
export async function saveStyleTraits(id: string, text: string): Promise<void> {
  await pool.query(`UPDATE concept_board_feedback SET style_traits = $2, updated_at = now() WHERE id = $1`, [id, text.slice(0, 2000)]);
}

export async function listFeedback(brand: string, limit = 200): Promise<FeedbackRow[]> {
  return db.select().from(conceptBoardFeedback).where(eq(conceptBoardFeedback.brand, brand)).orderBy(desc(conceptBoardFeedback.createdAt)).limit(limit);
}

export async function getFeedback(brand: string, id: string): Promise<FeedbackRow | null> {
  const [row] = await db.select().from(conceptBoardFeedback).where(and(eq(conceptBoardFeedback.brand, brand), eq(conceptBoardFeedback.id, id))).limit(1);
  return row ?? null;
}

export async function cancelFeedback(brand: string, id: string): Promise<"cancelled" | "requested" | "none"> {
  const queued = await pool.query(
    `UPDATE concept_board_feedback SET status = 'cancelled', finished_at = now(), updated_at = now()
     WHERE brand = $1 AND id = $2 AND status = 'queued'`,
    [brand, id],
  );
  if (queued.rowCount) return "cancelled";
  const running = await pool.query(
    `UPDATE concept_board_feedback SET cancel_requested = true, updated_at = now()
     WHERE brand = $1 AND id = $2 AND status = 'running'`,
    [brand, id],
  );
  return running.rowCount ? "requested" : "none";
}

export async function claimNextFeedback(): Promise<FeedbackRow | null> {
  const result = await pool.query<{ id: string }>(`
    WITH next AS (
      SELECT id FROM concept_board_feedback
      WHERE status = 'queued'
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE concept_board_feedback AS f
    SET status = 'running', attempts = f.attempts + 1, started_at = COALESCE(f.started_at, now()), updated_at = now()
    FROM next WHERE f.id = next.id
    RETURNING f.id
  `);
  const id = result.rows[0]?.id;
  if (!id) return null;
  const [row] = await db.select().from(conceptBoardFeedback).where(eq(conceptBoardFeedback.id, id)).limit(1);
  return row ?? null;
}

export async function feedbackCancelRequested(id: string): Promise<boolean> {
  const result = await pool.query<{ cancel_requested: boolean }>(
    `SELECT cancel_requested FROM concept_board_feedback WHERE id = $1`,
    [id],
  );
  return result.rows[0]?.cancel_requested === true;
}

export async function appendProduced(id: string, number: number, familyId: string | null): Promise<void> {
  await pool.query(
    `UPDATE concept_board_feedback
     SET produced_numbers = produced_numbers || to_jsonb($2::int), family_id = COALESCE(family_id, $3), updated_at = now()
     WHERE id = $1`,
    [id, number, familyId],
  );
}

export async function heartbeatFeedback(id: string): Promise<void> {
  await pool.query(`UPDATE concept_board_feedback SET updated_at = now() WHERE id = $1 AND status = 'running'`, [id]);
}

export async function finishFeedback(
  id: string,
  outcome: { status: "done" | "failed" | "cancelled"; error?: string; writerCostUsd?: number | null; passesCostUsd?: number | null },
): Promise<void> {
  await pool.query(
    `UPDATE concept_board_feedback
     SET status = $2, error = $3, writer_cost_usd = COALESCE($4, writer_cost_usd),
         passes_cost_usd = COALESCE($5, passes_cost_usd), finished_at = now(), updated_at = now()
     WHERE id = $1 AND status = 'running'`,
    [id, outcome.status, (outcome.error || "").slice(0, 500), outcome.writerCostUsd ?? null, outcome.passesCostUsd ?? null],
  );
}

/** Running rows whose worker stopped heartbeating go back to queued (or fail after three tries). */
export async function reclaimStale(staleMs: number, excludeFeedbackIds: string[], excludeConceptIds: string[]): Promise<{ recovered: number; failedReferenceUrls: string[] }> {
  const f = excludeFeedbackIds.length ? excludeFeedbackIds : ["-"];
  const c = excludeConceptIds.length ? excludeConceptIds : ["-"];
  const feedback = await pool.query<{ reference_url: string | null; attempts: number }>(
    `UPDATE concept_board_feedback
     SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
         error = CASE WHEN attempts >= 3 THEN 'The worker stopped three times on this line.' ELSE error END,
         finished_at = CASE WHEN attempts >= 3 THEN now() ELSE finished_at END,
         updated_at = now()
     WHERE status = 'running' AND updated_at < now() - ($1::int * interval '1 millisecond')
       AND NOT (id = ANY($2::text[]))
     RETURNING reference_url, attempts`,
    [staleMs, f],
  );
  const failedReferenceUrls = feedback.rows.filter((row) => row.attempts >= 3 && row.reference_url).map((row) => row.reference_url as string);
  const sends = await pool.query(
    `UPDATE concept_board_concepts
     SET send_status = CASE WHEN send_attempts >= 3 THEN 'failed' ELSE 'queued' END,
         send_error = CASE WHEN send_attempts >= 3 THEN 'The send worker stopped three times on this concept.' ELSE send_error END,
         updated_at = now()
     WHERE send_status = 'running' AND updated_at < now() - ($1::int * interval '1 millisecond')
       AND NOT (id = ANY($2::text[]))`,
    [staleMs, c],
  );
  const research = await pool.query(
    `UPDATE concept_board_research_runs
     SET status = CASE WHEN attempts >= 2 THEN 'failed' ELSE 'queued' END,
         error = CASE WHEN attempts >= 2 THEN 'The research worker stopped twice on this run.' ELSE error END,
         finished_at = CASE WHEN attempts >= 2 THEN now() ELSE finished_at END,
         updated_at = now()
     WHERE status = 'running' AND updated_at < now() - ($1::int * interval '1 millisecond')`,
    [staleMs],
  );
  return { recovered: (feedback.rowCount || 0) + (sends.rowCount || 0) + (research.rowCount || 0), failedReferenceUrls };
}

export async function brandSpend(brand: string): Promise<{ thumbnailsUsd: number; writerUsd: number; passesUsd: number; researchUsd: number; count: number }> {
  const result = await pool.query<{ thumbs: string | null; writer: string | null; passes: string | null; research: string | null; count: string }>(
    `SELECT
       (SELECT COALESCE(SUM(cost_usd), 0) FROM concept_board_concepts WHERE brand = $1) AS thumbs,
       (SELECT COALESCE(SUM(writer_cost_usd), 0) FROM concept_board_feedback WHERE brand = $1) AS writer,
       (SELECT COALESCE(SUM(passes_cost_usd), 0) FROM concept_board_feedback WHERE brand = $1) AS passes,
       (SELECT COALESCE(SUM(cost_usd), 0) FROM concept_board_research_runs WHERE brand = $1) AS research,
       (SELECT COUNT(*) FROM concept_board_concepts WHERE brand = $1) AS count`,
    [brand],
  );
  const row = result.rows[0];
  return {
    thumbnailsUsd: Number(row?.thumbs || 0),
    writerUsd: Number(row?.writer || 0),
    passesUsd: Number(row?.passes || 0),
    researchUsd: Number(row?.research || 0),
    count: Number(row?.count || 0),
  };
}

// ── Research sources (approval gate) ─────────────────────────────────────────

export function normaliseDomain(raw: string): string {
  let host = String(raw || "").trim().toLowerCase();
  host = host.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].split("@").pop() || "";
  host = host.replace(/:\d+$/, "").replace(/^www\./, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return "";
  return host;
}

export async function listSources(brand: string): Promise<SourceRow[]> {
  return db.select().from(conceptBoardSources).where(eq(conceptBoardSources.brand, brand)).orderBy(asc(conceptBoardSources.createdAt));
}

/** Approved domains only. Proposed and removed rows never enter the allowlist. */
export async function approvedSources(brand: string, kind?: ConceptBoardSourceKind): Promise<SourceRow[]> {
  const where = kind
    ? and(eq(conceptBoardSources.brand, brand), eq(conceptBoardSources.status, "approved"), eq(conceptBoardSources.kind, kind))
    : and(eq(conceptBoardSources.brand, brand), eq(conceptBoardSources.status, "approved"));
  return db.select().from(conceptBoardSources).where(where).orderBy(asc(conceptBoardSources.domain));
}

export async function upsertSource(values: {
  brand: string;
  kind: ConceptBoardSourceKind;
  domain: string;
  label: string;
  reason: string;
  status: "proposed" | "approved";
  addedBy: "board" | "operator";
}): Promise<SourceRow | null> {
  const domain = normaliseDomain(values.domain);
  if (!domain) return null;
  const now = new Date();
  const [row] = await db
    .insert(conceptBoardSources)
    .values({ ...values, domain, label: values.label.slice(0, 120), reason: values.reason.slice(0, 400), decidedAt: values.status === "approved" ? now : null, updatedAt: now })
    .onConflictDoUpdate({
      target: [conceptBoardSources.brand, conceptBoardSources.domain],
      set: {
        // A board proposal never downgrades an operator decision; an operator add always approves.
        ...(values.addedBy === "operator"
          ? { status: values.status, kind: values.kind, decidedAt: now, addedBy: "operator" }
          : {}),
        label: values.label.slice(0, 120) || undefined,
        reason: values.reason.slice(0, 400) || undefined,
        updatedAt: now,
      },
    })
    .returning();
  return row ?? null;
}

export async function decideSource(brand: string, id: string, status: "approved" | "removed"): Promise<SourceRow | null> {
  const [row] = await db
    .update(conceptBoardSources)
    .set({ status, decidedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(conceptBoardSources.brand, brand), eq(conceptBoardSources.id, id)))
    .returning();
  return row ?? null;
}

// ── Research runs + scrubbed records ─────────────────────────────────────────

export async function enqueueResearchRun(brand: string, kind: ConceptBoardSourceKind, sourceIds: string[]): Promise<ResearchRunRow> {
  const [row] = await db.insert(conceptBoardResearchRuns).values({ brand, kind, sourceIds }).returning();
  return row;
}

export async function listResearchRuns(brand: string, limit = 30): Promise<ResearchRunRow[]> {
  return db.select().from(conceptBoardResearchRuns).where(eq(conceptBoardResearchRuns.brand, brand)).orderBy(desc(conceptBoardResearchRuns.createdAt)).limit(limit);
}

export async function claimNextResearchRun(): Promise<ResearchRunRow | null> {
  const result = await pool.query<{ id: string }>(`
    WITH next AS (
      SELECT id FROM concept_board_research_runs
      WHERE status = 'queued'
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE concept_board_research_runs AS r
    SET status = 'running', attempts = r.attempts + 1, started_at = COALESCE(r.started_at, now()), heartbeat_at = now(), updated_at = now()
    FROM next WHERE r.id = next.id
    RETURNING r.id
  `);
  const id = result.rows[0]?.id;
  if (!id) return null;
  const [row] = await db.select().from(conceptBoardResearchRuns).where(eq(conceptBoardResearchRuns.id, id)).limit(1);
  return row ?? null;
}

export async function heartbeatResearchRun(id: string): Promise<void> {
  await pool.query(`UPDATE concept_board_research_runs SET heartbeat_at = now(), updated_at = now() WHERE id = $1 AND status = 'running'`, [id]);
}

export async function finishResearchRun(
  id: string,
  outcome: { status: "done" | "failed"; summary?: string; observed?: number; searches?: number; costUsd?: number | null; error?: string },
): Promise<void> {
  await pool.query(
    `UPDATE concept_board_research_runs
     SET status = $2, summary = $3, observed = $4, searches = $5, cost_usd = $6, error = $7, finished_at = now(), updated_at = now()
     WHERE id = $1 AND status = 'running'`,
    [id, outcome.status, (outcome.summary || "").slice(0, 4000), outcome.observed ?? 0, outcome.searches ?? 0, outcome.costUsd ?? null, (outcome.error || "").slice(0, 500)],
  );
}

export async function insertResearchRecords(rows: Array<{
  brand: string;
  runId: string;
  sourceId: string | null;
  kind: ConceptBoardRecordKind;
  formatId: string | null;
  subject: string;
  text: string;
  hasWords: boolean | null;
  count: number;
  note: string;
  url: string | null;
}>): Promise<number> {
  if (!rows.length) return 0;
  await db.insert(conceptBoardResearchRecords).values(rows);
  return rows.length;
}

export async function listResearchRecords(brand: string, kind?: ConceptBoardRecordKind, limit = 400): Promise<ResearchRecordRow[]> {
  const where = kind
    ? and(eq(conceptBoardResearchRecords.brand, brand), eq(conceptBoardResearchRecords.kind, kind))
    : eq(conceptBoardResearchRecords.brand, brand);
  return db.select().from(conceptBoardResearchRecords).where(where).orderBy(desc(conceptBoardResearchRecords.createdAt)).limit(limit);
}

// ── Format taxonomy ──────────────────────────────────────────────────────────

export async function listFormats(brand: string): Promise<FormatRow[]> {
  return db.select().from(conceptBoardFormats).where(eq(conceptBoardFormats.brand, brand)).orderBy(asc(conceptBoardFormats.createdAt));
}

export async function insertFormats(rows: Array<{
  brand: string;
  slug: string;
  name: string;
  description: string;
  status: "active" | "proposed";
  origin: "starter" | "board" | "operator";
}>): Promise<FormatRow[]> {
  if (!rows.length) return [];
  return db.insert(conceptBoardFormats).values(rows).onConflictDoNothing().returning();
}

export async function updateFormat(brand: string, id: string, patch: {
  name?: string;
  description?: string;
  status?: "active" | "proposed" | "merged";
  mergedInto?: string | null;
}): Promise<FormatRow | null> {
  const [row] = await db
    .update(conceptBoardFormats)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(conceptBoardFormats.brand, brand), eq(conceptBoardFormats.id, id)))
    .returning();
  return row ?? null;
}

/** Re-point concepts and research records from a merged format to its survivor. */
export async function repointFormat(brand: string, fromId: string, toId: string): Promise<void> {
  await pool.query(`UPDATE concept_board_concepts SET format_id = $3, updated_at = now() WHERE brand = $1 AND format_id = $2`, [brand, fromId, toId]);
  await pool.query(`UPDATE concept_board_research_records SET format_id = $3 WHERE brand = $1 AND format_id = $2`, [brand, fromId, toId]);
}

/** Per-format tallies for the hit-rate blend. One query each; all brand-scoped. */
export async function formatTallies(brand: string): Promise<{
  niche: Map<string, number>;
  nicheObserved: number;
  own: Map<string, { made: number; hits: number }>;
  verdicts: Map<string, { approved: number; dud: number }>;
}> {
  const niche = await pool.query<{ format_id: string | null; total: string }>(
    `SELECT format_id, SUM(count) AS total
     FROM concept_board_research_records
     WHERE brand = $1 AND kind = 'format_observation'
     GROUP BY format_id`,
    [brand],
  );
  const nicheMap = new Map<string, number>();
  let nicheObserved = 0;
  for (const row of niche.rows) {
    const total = Number(row.total || 0);
    nicheObserved += total;
    if (row.format_id) nicheMap.set(row.format_id, total);
  }
  // Own: sent concepts whose premium candidate reached a product; a hit is ≥1 sale on it.
  const own = await pool.query<{ format_id: string; made: string; hits: string }>(
    `SELECT c.format_id,
            COUNT(DISTINCT c.id) AS made,
            COUNT(DISTINCT c.id) FILTER (WHERE EXISTS (
              SELECT 1 FROM design_product_events e
              JOIN design_products p ON p.id = e.design_product_id
              WHERE p.job_id = c.candidate_id AND e.event_type = 'sale'
            )) AS hits
     FROM concept_board_concepts c
     WHERE c.brand = $1 AND c.status = 'sent' AND c.format_id IS NOT NULL AND c.candidate_id IS NOT NULL
     GROUP BY c.format_id`,
    [brand],
  ).catch(() => ({ rows: [] as Array<{ format_id: string; made: string; hits: string }> }));
  const ownMap = new Map<string, { made: number; hits: number }>();
  for (const row of own.rows) ownMap.set(row.format_id, { made: Number(row.made || 0), hits: Number(row.hits || 0) });
  const verdicts = await pool.query<{ format_id: string; approved: string; dud: string }>(
    `SELECT format_id,
            COUNT(*) FILTER (WHERE status IN ('approved','sent')) AS approved,
            COUNT(*) FILTER (WHERE status = 'dud') AS dud
     FROM concept_board_concepts
     WHERE brand = $1 AND format_id IS NOT NULL AND status IN ('approved','sent','dud')
     GROUP BY format_id`,
    [brand],
  );
  const verdictMap = new Map<string, { approved: number; dud: number }>();
  for (const row of verdicts.rows) verdictMap.set(row.format_id, { approved: Number(row.approved || 0), dud: Number(row.dud || 0) });
  return { niche: nicheMap, nicheObserved, own: ownMap, verdicts: verdictMap };
}