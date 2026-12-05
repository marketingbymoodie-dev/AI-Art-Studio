/**
 * Concept Board — operator-only. Every route: platform admin + a Petposterous /
 * Pet Stage session. Approve and dud are status writes; only POST /send reaches
 * the premium pipeline, and only through the background send lane.
 */
import type { Express, RequestHandler, Response } from "express";
import {
  conceptBoardBrandLabel,
  normalizeConceptBoardQuality,
  parseFeedbackLine,
  type ConceptBoardSettingsView,
} from "@shared/conceptBoard";
import { catalogueShopDomain } from "@shared/operatorCatalogue";
import { catalogueConceptShopAllowed } from "../catalogue-concept";
import { requirePlatformAdmin } from "../platformAdmin";
import { signedLibraryUrl, signedLibraryUrls } from "../mockup-library-store";
import { readConceptBoardEnv, resolveBoardRender } from "../concept-board/config";
import * as store from "../concept-board/store";
import { listOwnDesigns } from "../concept-board/seeds";
import { kickConceptBoardWorker } from "../concept-board/worker";
import { parseReferenceUrl } from "../concept-board/reference";
import { addOperatorRule, decideTasteRule, deleteTasteRule, listTasteRules, proposeTasteRules } from "../concept-board/taste";

const THUMB_URL_TTL_S = 6 * 60 * 60;

function brandFor(req: any, res: Response): string | null {
  if (!requirePlatformAdmin(req, res)) return null;
  if (!catalogueConceptShopAllowed(req.shopDomain)) {
    res.status(400).json({ error: "The Concept Board is only available on Petposterous." });
    return null;
  }
  return catalogueShopDomain(req.shopDomain);
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((item) => String(item || "").trim()).filter((item) => /^[0-9a-f-]{36}$/i.test(item))));
}

async function settingsView(brand: string): Promise<ConceptBoardSettingsView> {
  const env = readConceptBoardEnv();
  const resolved = resolveBoardRender(await store.readSettings(brand), env);
  return {
    brand,
    brandLabel: conceptBoardBrandLabel(brand),
    model: resolved.model,
    quality: resolved.quality,
    modelSource: resolved.modelSource,
    qualitySource: resolved.qualitySource,
    keyConfigured: env.keyConfigured,
    models: resolved.models,
    estimates: resolved.estimates,
  };
}

export function registerConceptBoardRoutes(app: Express, deps: { isAuthenticated: RequestHandler }) {
  const { isAuthenticated } = deps;

  app.get("/api/platform/concept-board/state", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const [settings, families, concepts, feedback, spend] = await Promise.all([
        settingsView(brand),
        store.listFamilies(brand),
        store.listConcepts(brand),
        store.listFeedback(brand),
        store.brandSpend(brand),
      ]);
      const urls = await signedLibraryUrls(concepts.map((row) => row.thumbPath), THUMB_URL_TTL_S).catch((err) => {
        console.warn("[concept-board] thumb signing failed:", (err as Error).message);
        return new Map<string, string>();
      });
      res.json({
        settings,
        spend,
        queueActive: feedback.some((row) => row.status === "queued" || row.status === "running")
          || concepts.some((row) => row.sendStatus === "queued" || row.sendStatus === "running"),
        families: families.map((row) => ({ id: row.id, name: row.name, feedbackId: row.feedbackId, createdAt: row.createdAt })),
        concepts: concepts.map((row) => ({
          id: row.id,
          number: row.number,
          familyId: row.familyId,
          parentId: row.parentId,
          feedbackId: row.feedbackId,
          status: row.status,
          brief: row.brief,
          tags: row.tags || [],
          thumbUrl: urls.get(row.thumbPath) ?? null,
          model: row.model,
          quality: row.quality,
          transparent: row.transparent,
          costUsd: row.costUsd != null ? Number(row.costUsd) : null,
          usage: row.usage,
          durationMs: row.durationMs,
          viewedAt: row.viewedAt,
          sendStatus: row.sendStatus,
          sendError: row.sendError,
          candidateId: row.candidateId,
          studioPath: row.candidateId ? `/admin/catalogue-studio?candidate=${row.candidateId}` : null,
          sentAt: row.sentAt,
          createdAt: row.createdAt,
        })),
        feedback: feedback.map((row) => ({
          id: row.id,
          text: row.text,
          lever: row.lever,
          targets: row.targets || [],
          requestedCount: row.requestedCount,
          seedCandidateIds: row.seedCandidateIds || [],
          referenceUrl: row.referenceUrl,
          styleTraits: row.styleTraits,
          status: row.status,
          cancelRequested: row.cancelRequested,
          error: row.error,
          producedNumbers: row.producedNumbers || [],
          familyId: row.familyId,
          writerCostUsd: row.writerCostUsd != null ? Number(row.writerCostUsd) : null,
          startedAt: row.startedAt,
          finishedAt: row.finishedAt,
          createdAt: row.createdAt,
        })),
      });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/settings", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const current = await settingsView(brand);
      const patch: { model?: string | null; quality?: "low" | "medium" | "high" | null } = {};
      if (req.body?.model !== undefined) {
        const model = req.body.model === null ? null : String(req.body.model || "").trim();
        if (model && !current.models.some((option) => option.id === model)) {
          res.status(400).json({ error: "That model is not offered on this board." });
          return;
        }
        patch.model = model || null;
      }
      if (req.body?.quality !== undefined) {
        const quality = req.body.quality === null ? null : normalizeConceptBoardQuality(req.body.quality);
        if (req.body.quality !== null && !quality) {
          res.status(400).json({ error: "Quality is low, medium or high." });
          return;
        }
        patch.quality = quality;
      }
      if (!Object.keys(patch).length) {
        res.status(400).json({ error: "Nothing to save." });
        return;
      }
      await store.saveSettings(brand, patch);
      res.json({ settings: await settingsView(brand) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/platform/concept-board/seeds", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      res.json({ seeds: await listOwnDesigns(brand) });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/feedback", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const text = String(req.body?.text || "").replace(/\s+/g, " ").trim().slice(0, 600);
      if (!text) {
        res.status(400).json({ error: "Type what you want." });
        return;
      }
      const parsed = parseFeedbackLine(text);
      if (parsed.targets.length) {
        const known = await store.conceptsByNumber(brand, parsed.targets);
        const missing = parsed.targets.filter((number) => !known.some((row) => row.number === number));
        if (missing.length) {
          res.status(400).json({ error: `Concept ${missing.join(", ")} is not on the board.` });
          return;
        }
      }
      // Reference URL is validated here; the image is fetched in the worker and reduced to text traits there.
      const referenceUrl = parseReferenceUrl(req.body?.referenceUrl)?.toString() ?? null;
      const row = await store.enqueueFeedback({
        brand,
        text,
        lever: parsed.lever,
        targets: parsed.targets,
        requestedCount: parsed.count,
        seedCandidateIds: idList(req.body?.seedCandidateIds),
        referenceUrl,
      });
      kickConceptBoardWorker();
      res.json({ id: row.id, lever: parsed.lever, targets: parsed.targets, count: parsed.count, status: row.status });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/feedback/:id/cancel", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const result = await store.cancelFeedback(brand, String(req.params.id || ""));
      if (result === "none") {
        res.status(400).json({ error: "That line is not queued or running." });
        return;
      }
      res.json({ ok: true, result });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  // Approve / dud / back to working. Status only — nothing renders, nothing is spent.
  app.post("/api/platform/concept-board/concepts/status", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const status = String(req.body?.status || "");
      if (status !== "approved" && status !== "dud" && status !== "working") {
        res.status(400).json({ error: "Status is approved, dud or working." });
        return;
      }
      const ids = idList(req.body?.ids);
      const updated = await store.setConceptStatus(brand, ids, status);
      res.json({ ok: true, updated });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/concepts/viewed", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      await store.markViewed(brand, idList(req.body?.ids));
      res.json({ ok: true });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/platform/concept-board/concepts/:id/artwork", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const [row] = await store.conceptsById(brand, idList([req.params.id]));
      if (!row) {
        res.status(404).json({ error: "That concept is not on the board." });
        return;
      }
      res.json({ url: await signedLibraryUrl(row.artworkPath, 60 * 60) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  // ── Taste file ──────────────────────────────────────────────────────────────
  app.get("/api/platform/concept-board/taste", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      res.json({ rules: await listTasteRules(brand) });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/taste", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      res.json({ rule: await addOperatorRule(brand, req.body?.text) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/taste/propose", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const result = await proposeTasteRules(brand);
      res.json({ proposed: result.proposed, considered: result.considered, costUsd: result.costUsd });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/taste/:id", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const id = String(req.params.id || "");
      const status = String(req.body?.status || "");
      if (status === "deleted") {
        res.json({ ok: await deleteTasteRule(brand, id) });
        return;
      }
      if (status !== "approved" && status !== "rejected") {
        res.status(400).json({ error: "Status is approved, rejected or deleted." });
        return;
      }
      res.json({ ok: await decideTasteRule(brand, id, status) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  // The only route that leads to a premium render. Approved rows only; the send lane does the work.
  app.post("/api/platform/concept-board/send", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const ids = idList(req.body?.ids);
      if (!ids.length) {
        res.status(400).json({ error: "Tick at least one approved concept." });
        return;
      }
      const queued = await store.queueSend(brand, ids);
      kickConceptBoardWorker();
      res.json({ ok: true, queued: queued.length, skipped: ids.length - queued.length });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });
}
