/**
 * Concept Board — operator-only. Every route: platform admin + a Petposterous /
 * Pet Stage session. Approve and dud are status writes; only POST /send reaches
 * the premium pipeline, and only through the background send lane.
 */
import { randomUUID } from "crypto";
import type { Express, RequestHandler, Response } from "express";
import {
  conceptBoardBrandLabel,
  formatSlug,
  normalizeConceptBoardQuality,
  parseFeedbackLine,
  type ConceptBoardSettingsView,
  type ConceptBoardSourceKind,
} from "@shared/conceptBoard";
import { catalogueShopDomain } from "@shared/operatorCatalogue";
import { catalogueConceptShopAllowed } from "../catalogue-concept";
import { requirePlatformAdmin } from "../platformAdmin";
import { removeLibraryObject, signedLibraryUrl, signedLibraryUrls, writeLibraryObject } from "../mockup-library-store";
import { readConceptBoardEnv, resolveBoardRender } from "../concept-board/config";
import * as store from "../concept-board/store";
import { listOwnDesigns } from "../concept-board/seeds";
import { kickConceptBoardWorker, realFeedbackDeps, scoreLineConcepts } from "../concept-board/worker";
import {
  assertCloserConceptCount,
  composeReferenceField,
  decodeReferenceUploads,
  normaliseReferenceKeeps,
  parseReferenceUrl,
  referenceImageBuffers,
  releaseReferenceUploads,
  removeStoredReferenceFiles,
  reserveReferenceUploads,
} from "../concept-board/reference";
import { addOperatorRule, decideTasteRule, deleteTasteRule, listTasteRules, proposeTasteRules } from "../concept-board/taste";
import { formatsWithHitRates } from "../concept-board/formats";
import { proposeSources, researchGroundingMarkdown, researchKinds } from "../concept-board/research";

const THUMB_URL_TTL_S = 6 * 60 * 60;

function sourceKind(value: unknown): ConceptBoardSourceKind | null {
  const kind = String(value || "");
  return researchKinds().includes(kind as ConceptBoardSourceKind) ? (kind as ConceptBoardSourceKind) : null;
}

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
  const stored = await store.readSettings(brand);
  const resolved = resolveBoardRender(stored, env);
  return {
    brand,
    brandLabel: conceptBoardBrandLabel(brand),
    model: resolved.model,
    quality: resolved.quality,
    promptShape: stored?.promptShape === "structured" ? "structured" : "house",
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
      const [settings, families, concepts, feedback, spend, formats, sources, researchRuns] = await Promise.all([
        settingsView(brand),
        store.listFamilies(brand),
        store.listConcepts(brand),
        store.listFeedback(brand),
        store.brandSpend(brand),
        formatsWithHitRates(brand),
        store.listSources(brand),
        store.listResearchRuns(brand),
      ]);
      const urls = await signedLibraryUrls(concepts.map((row) => row.thumbPath), THUMB_URL_TTL_S).catch((err) => {
        console.warn("[concept-board] thumb signing failed:", (err as Error).message);
        return new Map<string, string>();
      });
      res.json({
        settings,
        spend,
        queueActive: feedback.some((row) => row.status === "queued" || row.status === "running")
          || concepts.some((row) => row.sendStatus === "queued" || row.sendStatus === "running")
          || researchRuns.some((row) => row.status === "queued" || row.status === "running"),
        families: families.map((row) => ({ id: row.id, name: row.name, feedbackId: row.feedbackId, createdAt: row.createdAt })),
        formats: formats.map((row) => ({
          id: row.id,
          slug: row.slug,
          name: row.name,
          description: row.description,
          status: row.status,
          mergedInto: row.mergedInto,
          origin: row.origin,
          hitRate: row.hitRate,
          points: row.points,
        })),
        sources: sources.map((row) => ({
          id: row.id,
          kind: row.kind,
          domain: row.domain,
          label: row.label,
          reason: row.reason,
          status: row.status,
          addedBy: row.addedBy,
          decidedAt: row.decidedAt,
          createdAt: row.createdAt,
        })),
        researchRuns: researchRuns.map((row) => ({
          id: row.id,
          kind: row.kind,
          sourceIds: row.sourceIds || [],
          status: row.status,
          summary: row.summary,
          observed: row.observed,
          searches: row.searches,
          costUsd: row.costUsd != null ? Number(row.costUsd) : null,
          error: row.error,
          startedAt: row.startedAt,
          finishedAt: row.finishedAt,
          createdAt: row.createdAt,
        })),
        concepts: concepts.map((row) => ({
          id: row.id,
          number: row.number,
          familyId: row.familyId,
          parentId: row.parentId,
          feedbackId: row.feedbackId,
          status: row.status,
          brief: row.brief,
          tags: row.tags || [],
          formatId: row.formatId,
          score: row.score,
          scoreBreakdown: row.scoreBreakdown,
          scoreWhy: row.scoreWhy,
          scoredAt: row.scoredAt,
          craft: row.craft,
          saying: row.saying,
          rights: row.rights,
          dropReason: row.dropReason,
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
          passesCostUsd: row.passesCostUsd != null ? Number(row.passesCostUsd) : null,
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
      const patch: { model?: string | null; quality?: "low" | "medium" | "high" | null; promptShape?: "house" | "structured" | null } = {};
      if (req.body?.promptShape !== undefined) {
        const shape = String(req.body.promptShape || "house");
        if (shape !== "house" && shape !== "structured") {
          res.status(400).json({ error: "Prompt shape is house or structured." });
          return;
        }
        patch.promptShape = shape === "house" ? null : "structured";
      }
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
      // Reference URL is validated here. Uploaded files are resized and stored.
      // Keep choices apply only to an uploaded file ticked as the operator's own design, never to a URL.
      const httpsUrl = parseReferenceUrl(req.body?.referenceUrl)?.toString() ?? null;
      const uploads = await decodeReferenceUploads(referenceImageBuffers(req.body?.referenceImages));
      const keeps = normaliseReferenceKeeps(uploads.length, req.body?.referenceKeeps);
      const conceptCount = parsed.lever === "edit" ? parsed.targets.length : parsed.count;
      assertCloserConceptCount(keeps, conceptCount);
      let reserved: number[] = [];
      const written: string[] = [];
      try {
        if (uploads.length) {
          reserved = reserveReferenceUploads(brand, uploads.length);
          for (const jpeg of uploads) {
            const path = `concept-board/refs/${randomUUID()}.jpg`;
            await writeLibraryObject(path, jpeg, "image/jpeg");
            written.push(path);
          }
        }
        const referenceUrl = composeReferenceField(
          httpsUrl,
          written.map((path, index) => ({ path, own: keeps[index]?.own === true, keep: keeps[index]?.keep ?? [] })),
        );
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
      } catch (err) {
        for (const path of written) {
          await removeLibraryObject(path).catch(() => undefined);
        }
        if (reserved.length) releaseReferenceUploads(brand, reserved);
        throw err;
      }
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/feedback/:id/cancel", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const id = String(req.params.id || "");
      const prior = await store.getFeedback(brand, id);
      const result = await store.cancelFeedback(brand, id);
      if (result === "none") {
        res.status(400).json({ error: "That line is not queued or running." });
        return;
      }
      if (result === "cancelled") await removeStoredReferenceFiles(prior?.referenceUrl, removeLibraryObject);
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

  // ── Research sources (approval gate) ───────────────────────────────────────
  // Propose: a text-only call suggests domains; nothing is fetched. Rows land as `proposed`.
  app.post("/api/platform/concept-board/sources/propose", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const kind = sourceKind(req.body?.kind);
      if (!kind) {
        res.status(400).json({ error: "Kind is competitor, market or buyer_language." });
        return;
      }
      const result = await proposeSources(brand, kind, String(req.body?.hint || "").slice(0, 300));
      res.json({ proposed: result.sources.length, costUsd: result.costUsd, sources: await store.listSources(brand) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  // Operator adds a domain by hand: approved straight away (the operator is the gate).
  app.post("/api/platform/concept-board/sources", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const kind = sourceKind(req.body?.kind);
      if (!kind) {
        res.status(400).json({ error: "Kind is competitor, market or buyer_language." });
        return;
      }
      const domain = store.normaliseDomain(String(req.body?.domain || ""));
      if (!domain) {
        res.status(400).json({ error: "Enter a site like example.com." });
        return;
      }
      const row = await store.upsertSource({ brand, kind, domain, label: String(req.body?.label || "").slice(0, 120), reason: "Added by operator.", status: "approved", addedBy: "operator" });
      res.json({ source: row });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/sources/:id", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const status = String(req.body?.status || "");
      if (status !== "approved" && status !== "removed") {
        res.status(400).json({ error: "Status is approved or removed." });
        return;
      }
      const row = await store.decideSource(brand, String(req.params.id || ""), status);
      if (!row) {
        res.status(404).json({ error: "That source is not on the board." });
        return;
      }
      res.json({ source: row });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  // Queue a research run. The worker builds the allowlist from approved rows only (research.ts).
  app.post("/api/platform/concept-board/research", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const kind = sourceKind(req.body?.kind);
      if (!kind) {
        res.status(400).json({ error: "Kind is competitor, market or buyer_language." });
        return;
      }
      const approved = await store.approvedSources(brand, kind);
      const wanted = idList(req.body?.sourceIds);
      const usable = wanted.length ? approved.filter((row) => wanted.includes(row.id)) : approved;
      if (!usable.length) {
        res.status(400).json({ error: "Approve at least one source for this lane first." });
        return;
      }
      const run = await store.enqueueResearchRun(brand, kind, usable.map((row) => row.id));
      kickConceptBoardWorker();
      res.json({ id: run.id, status: run.status, domains: usable.map((row) => row.domain) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.get("/api/platform/concept-board/research/records", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const records = await store.listResearchRecords(brand, undefined, 500);
      res.json({
        records: records.map((row) => ({
          id: row.id,
          runId: row.runId,
          kind: row.kind,
          formatId: row.formatId,
          subject: row.subject,
          text: row.text,
          hasWords: row.hasWords,
          count: row.count,
          note: row.note,
          url: row.url,
          createdAt: row.createdAt,
        })),
        grounding: (await researchGroundingMarkdown(brand)).markdown,
      });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message || e) });
    }
  });

  // ── Format taxonomy ────────────────────────────────────────────────────────
  app.post("/api/platform/concept-board/formats", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const name = String(req.body?.name || "").replace(/\s+/g, " ").trim().slice(0, 60);
      const slug = formatSlug(name);
      if (!slug) {
        res.status(400).json({ error: "Give the format a name." });
        return;
      }
      const [row] = await store.insertFormats([{ brand, slug, name, description: String(req.body?.description || "").slice(0, 240), status: "active", origin: "operator" }]);
      if (!row) {
        res.status(400).json({ error: "A format with that name already exists." });
        return;
      }
      res.json({ format: row });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  app.post("/api/platform/concept-board/formats/:id", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const id = String(req.params.id || "");
      const action = String(req.body?.action || "");
      if (action === "merge") {
        const into = String(req.body?.into || "");
        const all = await store.listFormats(brand);
        if (!all.some((row) => row.id === into && row.status === "active") || into === id) {
          res.status(400).json({ error: "Pick an active format to merge into." });
          return;
        }
        await store.repointFormat(brand, id, into);
        res.json({ format: await store.updateFormat(brand, id, { status: "merged", mergedInto: into }) });
        return;
      }
      if (action === "approve") {
        res.json({ format: await store.updateFormat(brand, id, { status: "active" }) });
        return;
      }
      if (action === "rename") {
        const name = String(req.body?.name || "").replace(/\s+/g, " ").trim().slice(0, 60);
        if (!name) {
          res.status(400).json({ error: "Give the format a name." });
          return;
        }
        res.json({ format: await store.updateFormat(brand, id, { name, description: String(req.body?.description ?? "").slice(0, 240) }) });
        return;
      }
      res.status(400).json({ error: "Action is approve, rename or merge." });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  // ── Rights override + rescore ──────────────────────────────────────────────
  app.post("/api/platform/concept-board/concepts/:id/rights-clear", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const ok = await store.clearConceptRights(brand, String(req.params.id || ""));
      if (!ok) {
        res.status(404).json({ error: "That concept is not on the board." });
        return;
      }
      res.json({ ok: true });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });

  // Text-only judge pass for concepts made before scoring existed (or a chosen set). One call per request.
  app.post("/api/platform/concept-board/rescore", isAuthenticated, async (req: any, res: Response) => {
    const brand = brandFor(req, res);
    if (!brand) return;
    try {
      const wanted = idList(req.body?.ids);
      const rows = wanted.length ? await store.conceptsById(brand, wanted) : await store.unscoredConcepts(brand, 40);
      const ids = rows.filter((row) => row.status !== "dropped").map((row) => row.id);
      if (!ids.length) {
        res.json({ scored: 0, costUsd: null });
        return;
      }
      const deps = await realFeedbackDeps();
      const [formats, research] = await Promise.all([deps.formatsForBrand(brand), deps.researchForBrand(brand)]);
      const costUsd = await scoreLineConcepts(brand, ids, formats, research, deps);
      res.json({ scored: ids.length, costUsd });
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
