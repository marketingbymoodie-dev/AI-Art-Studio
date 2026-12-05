/**
 * Concept Board rows. Approve / dud / un-approve are status writes only — no
 * provider is ever called from here.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { ConceptBoardBrief, ConceptBoardQuality, ConceptBoardStatus } from "@shared/conceptBoard";
import { conceptBoardConcepts, conceptBoardFamilies, conceptBoardFeedback, conceptBoardSettings } from "@shared/schema";
import { db, pool } from "../db";

export type ConceptRow = typeof conceptBoardConcepts.$inferSelect;
export type FamilyRow = typeof conceptBoardFamilies.$inferSelect;
export type FeedbackRow = typeof conceptBoardFeedback.$inferSelect;
export type SettingsRow = typeof conceptBoardSettings.$inferSelect;

export async function readSettings(brand: string): Promise<SettingsRow | null> {
  const [row] = await db.select().from(conceptBoardSettings).where(eq(conceptBoardSettings.brand, brand)).limit(1);
  return row ?? null;
}

export async function saveSettings(brand: string, patch: { model?: string | null; quality?: ConceptBoardQuality | null }): Promise<SettingsRow> {
  const now = new Date();
  const [row] = await db
    .insert(conceptBoardSettings)
    .values({ brand, model: patch.model ?? null, quality: patch.quality ?? null, updatedAt: now })
    .onConflictDoUpdate({
      target: conceptBoardSettings.brand,
      set: {
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.quality !== undefined ? { quality: patch.quality } : {}),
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
}): Promise<ConceptRow> {
  const [row] = await db.insert(conceptBoardConcepts).values({
    ...values,
    costUsd: values.costUsd != null ? values.costUsd.toFixed(6) : null,
  }).returning();
  return row;
}

/** Status writes only. Sent rows keep their status; the send lane owns them. */
export async function setConceptStatus(brand: string, ids: string[], status: Exclude<ConceptBoardStatus, "sent">): Promise<number> {
  if (!ids.length) return 0;
  const result = await pool.query(
    `UPDATE concept_board_concepts SET status = $3, updated_at = now()
     WHERE brand = $1 AND id = ANY($2::text[]) AND status <> 'sent' AND send_status IS DISTINCT FROM 'running'`,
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
  outcome: { status: "done" | "failed" | "cancelled"; error?: string; writerCostUsd?: number | null },
): Promise<void> {
  await pool.query(
    `UPDATE concept_board_feedback
     SET status = $2, error = $3, writer_cost_usd = COALESCE($4, writer_cost_usd), finished_at = now(), updated_at = now()
     WHERE id = $1 AND status = 'running'`,
    [id, outcome.status, (outcome.error || "").slice(0, 500), outcome.writerCostUsd ?? null],
  );
}

/** Running rows whose worker stopped heartbeating go back to queued (or fail after three tries). */
export async function reclaimStale(staleMs: number, excludeFeedbackIds: string[], excludeConceptIds: string[]): Promise<number> {
  const f = excludeFeedbackIds.length ? excludeFeedbackIds : ["-"];
  const c = excludeConceptIds.length ? excludeConceptIds : ["-"];
  const feedback = await pool.query(
    `UPDATE concept_board_feedback
     SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
         error = CASE WHEN attempts >= 3 THEN 'The worker stopped three times on this line.' ELSE error END,
         finished_at = CASE WHEN attempts >= 3 THEN now() ELSE finished_at END,
         updated_at = now()
     WHERE status = 'running' AND updated_at < now() - ($1::int * interval '1 millisecond')
       AND NOT (id = ANY($2::text[]))`,
    [staleMs, f],
  );
  const sends = await pool.query(
    `UPDATE concept_board_concepts
     SET send_status = CASE WHEN send_attempts >= 3 THEN 'failed' ELSE 'queued' END,
         send_error = CASE WHEN send_attempts >= 3 THEN 'The send worker stopped three times on this concept.' ELSE send_error END,
         updated_at = now()
     WHERE send_status = 'running' AND updated_at < now() - ($1::int * interval '1 millisecond')
       AND NOT (id = ANY($2::text[]))`,
    [staleMs, c],
  );
  return (feedback.rowCount || 0) + (sends.rowCount || 0);
}

export async function brandSpend(brand: string): Promise<{ thumbnailsUsd: number; writerUsd: number; count: number }> {
  const result = await pool.query<{ thumbs: string | null; writer: string | null; count: string }>(
    `SELECT
       (SELECT COALESCE(SUM(cost_usd), 0) FROM concept_board_concepts WHERE brand = $1) AS thumbs,
       (SELECT COALESCE(SUM(writer_cost_usd), 0) FROM concept_board_feedback WHERE brand = $1) AS writer,
       (SELECT COUNT(*) FROM concept_board_concepts WHERE brand = $1) AS count`,
    [brand],
  );
  const row = result.rows[0];
  return { thumbnailsUsd: Number(row?.thumbs || 0), writerUsd: Number(row?.writer || 0), count: Number(row?.count || 0) };
}