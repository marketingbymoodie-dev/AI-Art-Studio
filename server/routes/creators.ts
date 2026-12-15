/**
 * Creator Marketplace — Phase 1–9 routes:
 * - Public apply, storefront, Storefront cart, analytics, credit packs
 * - Admin applications, quotas, ledger, partner/payouts, beta lifecycle
 */
import { type Express, type Response } from "express";
import { and, asc, desc, eq, gte, ilike, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  creatorApplications,
  creatorCustomizerPages,
  creatorDailyStats,
  creatorEmailLog,
  creatorNotes,
  creatorOrderLines,
  creatorOrders,
  creators,
  customizerPages,
  generationJobs,
  productTypes,
} from "@shared/schema";
import {
  CREATOR_APPLICATION_STATUSES,
  CREATOR_APPLY_TRACKS,
  CREATOR_PAYOUT_METHODS,
  CREATOR_STATUSES,
  DEFAULT_CREATOR_BETA_DAYS,
  DEFAULT_CREATOR_FREE_GENS_PER_CUSTOMER,
  DEFAULT_CREATOR_MONTHLY_GENERATION_ALLOWANCE,
  SOCIAL_PLATFORMS,
  applicationStatusForCreatorStatus,
  CREATOR_SOCIAL_HANDLE_INVALID_MESSAGE,
  clampFreeGensPerCustomer,
  clampMonthlyGenerationAllowance,
  mergeCreatorBranding,
  normalizeCreatorUsername,
  parseCreatorSocials,
  referralFlatPayoutDefaults,
  sanitizeCreatorBio,
  sanitizeCreatorImageUrl,
  sanitizeCreatorShopName,
  sanitizeCreatorSocials,
  isApplyShopNameAllowed,
  APPLY_SHOP_NAME_INVALID_MESSAGE,
  type CreatorApplicationStatus,
  type CreatorApplyTrack,
  type CreatorPayoutMethod,
} from "@shared/creatorMarketplace";
import { includeLineInDesignBreakdown } from "../creator-order-design";
import { designsForOrderLines } from "../creator-order-design-load";
import { trafficGaugesByCreator } from "../creator-traffic-floor-alert";
import { referredTrafficFloor } from "../creator-traffic-floor";
import { requirePlatformAdmin } from "../platformAdmin";
import {
  getAiGenerationCostUsd,
  getCreatorPlatformShopDomain,
  getCreatorPlatformStorefrontToken,
  getLandingContent,
  getTermsContent,
  isCreatorCartPrintifyTestOpen,
  isCreatorMarketplaceEnabled,
  requestLooksLikeStagingHost,
  saveLandingContent,
  saveTermsContent,
} from "../creator-config";
import {
  creatorReturnCheckoutAttributes,
  getCreatorStorefrontByUsername,
  healApplicationStatusesFromCreators,
  invalidateCreatorHostCache,
  lookupCreatorByUsername,
  renameCreatorHandle,
  resolveCreatorHandleAvailability,
  sanitizeCreatorForAdmin,
  syncLinkedApplicationFromCreator,
} from "../creator-host";
import {
  addLinesToCreatorCart,
  createCreatorCheckoutCart,
  getCreatorCart,
  hideBuyerFacingCreatorCartProperties,
  isCreatorCartLineId,
  isCreatorStorefrontConfigured,
  removeCreatorCartLines,
  updateCreatorCartLine,
  updateCreatorCartLineAttributes,
} from "../shopify-storefront";
import { LINE_AOP_PANELS_KEY, LINE_AOP_PENDING_KEY } from "@shared/linePlacementSnapshot";
import { attachAopPanelSnapshotToLineAttributes } from "../aop-line-snapshot";
import { enrichCreatorCartPrintFiles } from "../creatorCartPrintFiles";
import { repairCreatorCartShadowVariants } from "../repairCreatorCartShadows";
import { submitCreatorCartTestOrder } from "../flat-order-fulfillment";
import {
  creatorMerchandiseMissingMessage,
  ensureVariantPublishedForStorefrontApi,
  isMerchandiseMissingError,
} from "../shopify-publications";
import {
  isCreatorEventType,
  recordCreatorEvent,
  resolveCreatorId,
  rollupCreatorDailyStats,
  upsertCreatorSession,
  utcDayKey,
} from "../creator-analytics";
import { checkCreatorRateLimit, clientIpFromReq } from "../creator-rate-limit";
import { ensureCreatorDiscountCodes } from "../creator-discounts";
import {
  applyCreatorBetaAction,
  getCreatorPayoutSummary,
  isCreatorBetaAction,
  listCreatorPayouts,
  parseSharePatch,
  recordCreatorPayout,
  updateCreatorPayoutStatus,
} from "../creator-partner";
import { isCreatorEmailsEnabled, queueCreatorEmail } from "../creator-emails";
import { normalizeMyshopifyShopDomain } from "../shopDomain";
import { storage } from "../storage";
import { displayRetailPrice, hasPositiveRetailPrice } from "@shared/shopifyVariantPriceSync";
import {
  CREATOR_ARTWORK_LIMIT,
  listCreatorArtworks,
  unlinkCreatorArtwork,
} from "../creator-artwork-library";

type AuthMw = any;

function marketplaceGate(res: Response): boolean {
  if (!isCreatorMarketplaceEnabled()) {
    res.status(404).json({ error: "Creator Marketplace is not enabled." });
    return false;
  }
  return true;
}

function parseFollowerCount(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "number" ? raw : parseInt(String(raw).replace(/,/g, ""), 10);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(1_000_000_000, Math.floor(n));
}

function parseOrderBound(value: unknown): Date | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function registerCreatorMarketplaceRoutes(
  app: Express,
  deps: { isAuthenticated: AuthMw },
) {
  const { isAuthenticated } = deps;

  app.get("/api/creators/status", async (_req, res) => {
    res.json({
      enabled: isCreatorMarketplaceEnabled(),
      aiGenerationCostUsd: await getAiGenerationCostUsd(),
    });
  });

  app.get("/api/creators/landing", async (_req, res) => {
    try {
      res.json({ content: await getLandingContent() });
    } catch (e: any) {
      console.error("[creators] landing read failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load landing" });
    }
  });

  app.get("/api/platform/landing", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    try {
      res.json({ content: await getLandingContent() });
    } catch (e: any) {
      console.error("[creators] admin landing read failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load landing" });
    }
  });

  app.put("/api/platform/landing", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    try {
      const content = await saveLandingContent(req.body?.content ?? req.body);
      res.json({ content });
    } catch (e: any) {
      console.error("[creators] admin landing save failed:", e);
      res.status(500).json({ error: e?.message || "Failed to save landing" });
    }
  });

  app.get("/api/terms", async (_req, res) => {
    try {
      res.setHeader("Cache-Control", "public, max-age=60, must-revalidate");
      res.json({ content: await getTermsContent() });
    } catch (e: any) {
      console.error("[terms] public read failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load terms" });
    }
  });

  app.get("/api/platform/terms", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    try {
      res.json({ content: await getTermsContent() });
    } catch (e: any) {
      console.error("[terms] admin read failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load terms" });
    }
  });

  app.put("/api/platform/terms", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    try {
      const content = await saveTermsContent(req.body?.content ?? req.body);
      res.json({ content });
    } catch (e: any) {
      console.error("[terms] admin save failed:", e);
      res.status(500).json({ error: e?.message || "Failed to save terms" });
    }
  });

  /** Public storefront boot payload (path fallback + client refresh). */
  app.get("/api/creators/storefront/:username", async (req, res) => {
    if (!isCreatorMarketplaceEnabled()) {
      return res.status(404).json({ error: "Creator Marketplace is not enabled." });
    }
    try {
      const boot = await getCreatorStorefrontByUsername(req.params.username);
      if (!boot) return res.status(404).json({ error: "Creator storefront not found." });
      res.json({ creator: boot });
    } catch (e: any) {
      console.error("[creators] storefront lookup failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load storefront" });
    }
  });

  app.post("/api/creators/storefront/:username/visit", async (req, res) => {
    if (!isCreatorMarketplaceEnabled()) {
      return res.status(404).json({ error: "Creator Marketplace is not enabled." });
    }
    try {
      const customerId = String(req.body?.customerId || "").trim();
      if (!customerId) return res.status(400).json({ error: "customerId is required" });
      const boot = await getCreatorStorefrontByUsername(req.params.username);
      if (!boot) return res.status(404).json({ error: "Creator storefront not found." });
      const { rememberCreatorShopVisit } = await import("../creator-shop-visits");
      await rememberCreatorShopVisit({
        customerId,
        creatorId: boot.id,
        creatorUsername: boot.username,
        shopName: boot.publicName || boot.username,
      });
      return res.json({ ok: true });
    } catch (e: any) {
      console.error("[creators] remember visit failed:", e);
      return res.status(500).json({ error: e?.message || "Failed to remember shop visit" });
    }
  });

  app.get("/api/creators/shop-name-available", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `shop-name:${clientIpFromReq(req)}`,
      limit: 40,
      windowMs: 10 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Too many checks. Try again shortly." });
    }
    try {
      const rawName = String(req.query.name || "");
      const lettersOnly =
        String(req.query.lettersOnly || "").trim() === "1" ||
        String(req.query.lettersOnly || "").trim() === "true";
      if (lettersOnly && rawName.trim() && !isApplyShopNameAllowed(rawName)) {
        return res.status(200).json({
          available: false,
          handle: null,
          error: APPLY_SHOP_NAME_INVALID_MESSAGE,
          code: "CREATOR_HANDLE_INVALID",
        });
      }
      const result = await resolveCreatorHandleAvailability({
        rawName,
        excludeApplicationId: String(req.query.applicationId || "").trim() || null,
        excludeCreatorId: String(req.query.creatorId || "").trim() || null,
      });
      if (!result.ok) {
        return res.status(200).json({
          available: false,
          handle: result.handle,
          takenHandle: result.takenHandle ?? null,
          error: result.error,
          code: result.code,
        });
      }
      res.json({
        available: true,
        handle: result.handle,
        shopName: result.shopName,
      });
    } catch (e: any) {
      console.error("[creators] shop-name check failed:", e);
      res.status(500).json({ error: e?.message || "Failed to check shop name" });
    }
  });

  app.post("/api/creators/apply", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `apply:${clientIpFromReq(req)}`,
      limit: 8,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Too many applications. Try again later." });
    }
    try {
      const body = req.body ?? {};
      const firstName = String(body.firstName || "").trim();
      const lastName = String(body.lastName || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const trackRaw = String(body.track || body.applyTrack || "creator").trim().toLowerCase();
      const applyTrack: CreatorApplyTrack = (CREATOR_APPLY_TRACKS as readonly string[]).includes(
        trackRaw,
      )
        ? (trackRaw as CreatorApplyTrack)
        : "creator";
      const shopifyStoreUrl = String(body.shopifyStoreUrl || "").trim() || null;
      const hasShopifyStore = applyTrack === "shopify" || !!body.hasShopifyStore;
      const termsAccepted = body.termsAccepted === true || body.termsAccepted === "true";

      const shopName = sanitizeCreatorShopName(body.shopName);
      if (shopName && !isApplyShopNameAllowed(shopName)) {
        return res.status(400).json({
          error: APPLY_SHOP_NAME_INVALID_MESSAGE,
        });
      }
      if (!firstName || !lastName || !email) {
        return res.status(400).json({
          error: "First name, last name, and email are required.",
        });
      }
      if (!shopName) {
        return res.status(400).json({
          error: "Shop name is required. This becomes your public store URL — not your personal name, unless that is your store name.",
        });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "Enter a valid email address." });
      }
      if (!termsAccepted) {
        return res.status(400).json({ error: "Please agree to the terms to apply." });
      }

      let socialPlatform = String(body.socialPlatform || "").trim().toLowerCase();
      let socialUsername = String(body.socialUsername || "").trim();
      let niche = String(body.niche || "").trim();
      const socials = parseCreatorSocials(
        body.socials,
        applyTrack === "creator"
          ? { platform: socialPlatform, username: socialUsername, url: body.socialUrl }
          : undefined,
      );

      if (applyTrack === "shopify") {
        if (!shopifyStoreUrl) {
          return res.status(400).json({ error: "Shopify store URL is required." });
        }
        socialPlatform = socialPlatform || "other";
        socialUsername = socialUsername || shopifyStoreUrl.replace(/^https?:\/\//, "").slice(0, 80);
        niche = niche || "Shopify store owner";
      } else {
        const primary = socials[0];
        if (!primary || !niche) {
          return res.status(400).json({
            error: !primary
              ? CREATOR_SOCIAL_HANDLE_INVALID_MESSAGE
              : "Social platform, handle, and niche are required.",
          });
        }
        socialPlatform = primary.platform;
        socialUsername = primary.username;
      }
      if (!(SOCIAL_PLATFORMS as readonly string[]).includes(socialPlatform)) {
        return res.status(400).json({ error: "Unsupported social platform." });
      }
      if (hasShopifyStore && !shopifyStoreUrl) {
        return res.status(400).json({ error: "Shopify store URL is required when you have a store." });
      }

      const payoutRaw = String(body.payoutMethod || "").trim().toLowerCase();
      const payoutMethod: CreatorPayoutMethod | null = (CREATOR_PAYOUT_METHODS as readonly string[]).includes(
        payoutRaw,
      )
        ? (payoutRaw as CreatorPayoutMethod)
        : null;
      const payoutDetail = String(body.payoutDetail || "").trim() || null;

      const handleCheck = await resolveCreatorHandleAvailability({ rawName: shopName });
      if (!handleCheck.ok) {
        return res.status(handleCheck.status).json({
          error: handleCheck.error,
          code: handleCheck.code,
          handle: handleCheck.handle,
          takenHandle: handleCheck.takenHandle ?? null,
        });
      }

      const [row] = await db
        .insert(creatorApplications)
        .values({
          firstName,
          lastName,
          email,
          socialPlatform,
          socialUsername,
          socialUrl: socials[0]?.url || String(body.socialUrl || "").trim() || null,
          socials: applyTrack === "creator" ? socials : [],
          followerCount: parseFollowerCount(body.followerCount),
          niche,
          audienceDescription: String(body.audienceDescription || "").trim() || null,
          hasShopifyStore,
          shopifyStoreUrl,
          interestedProducts: String(body.interestedProducts || "").trim() || null,
          preferredCategory: String(body.preferredCategory || "").trim() || null,
          whyParticipate: String(body.whyParticipate || "").trim() || null,
          expectedReach: String(body.expectedReach || "").trim() || null,
          additionalInfo: String(body.additionalInfo || "").trim() || null,
          applyTrack,
          payoutMethod,
          payoutDetail,
          termsAcceptedAt: new Date(),
          shopName: handleCheck.shopName,
          assignedUsername: handleCheck.handle,
          status: "submitted",
        })
        .returning();

      res.status(201).json({ application: row });
    } catch (e: any) {
      console.error("[creators] apply failed:", e);
      res.status(500).json({ error: e?.message || "Failed to submit application" });
    }
  });

  app.get(
    "/api/platform/creators/applications",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        await healApplicationStatusesFromCreators().catch((e) =>
          console.error("[creators] application status heal failed:", e),
        );
        const status = String(req.query.status || "").trim();
        const q = String(req.query.q || "").trim();
        const conditions = [];
        if (status && (CREATOR_APPLICATION_STATUSES as readonly string[]).includes(status)) {
          conditions.push(eq(creatorApplications.status, status));
        }
        if (q) {
          const like = `%${q}%`;
          conditions.push(
            or(
              ilike(creatorApplications.email, like),
              ilike(creatorApplications.firstName, like),
              ilike(creatorApplications.lastName, like),
              ilike(creatorApplications.socialUsername, like),
              ilike(creatorApplications.shopName, like),
              ilike(creatorApplications.assignedUsername, like),
              ilike(creatorApplications.niche, like),
            )!,
          );
        }
        const where = conditions.length ? and(...conditions) : undefined;
        const rows = await db
          .select()
          .from(creatorApplications)
          .where(where)
          .orderBy(desc(creatorApplications.createdAt))
          .limit(200);
        res.json({ applications: rows });
      } catch (e: any) {
        console.error("[creators] list applications failed:", e);
        res.status(500).json({ error: e?.message || "Failed to list applications" });
      }
    },
  );

  app.get(
    "/api/platform/creators/applications/:id",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const [row] = await db
        .select()
        .from(creatorApplications)
        .where(eq(creatorApplications.id, req.params.id))
        .limit(1);
      if (!row) return res.status(404).json({ error: "Application not found" });
      const notes = await db
        .select()
        .from(creatorNotes)
        .where(eq(creatorNotes.applicationId, row.id))
        .orderBy(desc(creatorNotes.createdAt));
      res.json({ application: row, notes });
    },
  );

  app.patch(
    "/api/platform/creators/applications/:id",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const [existing] = await db
          .select()
          .from(creatorApplications)
          .where(eq(creatorApplications.id, req.params.id))
          .limit(1);
        if (!existing) return res.status(404).json({ error: "Application not found" });

        const body = req.body ?? {};
        const patch: Record<string, unknown> = { updatedAt: new Date() };

        if (body.adminNotes !== undefined) {
          patch.adminNotes = String(body.adminNotes || "");
        }
        if (body.shopName !== undefined) {
          const nextShop = sanitizeCreatorShopName(body.shopName);
          patch.shopName = nextShop;
        }
        if (body.assignedUsername !== undefined || body.shopName !== undefined) {
          const rawHandle = String(
            body.assignedUsername ?? body.shopName ?? existing.shopName ?? "",
          );
          if (rawHandle.trim()) {
            const handleCheck = await resolveCreatorHandleAvailability({
              rawName: rawHandle,
              excludeApplicationId: existing.id,
              excludeCreatorId: existing.creatorId,
            });
            if (!handleCheck.ok) {
              return res.status(handleCheck.status).json({
                error: handleCheck.error,
                code: handleCheck.code,
                handle: handleCheck.handle,
                takenHandle: handleCheck.takenHandle ?? null,
              });
            }
            patch.assignedUsername = handleCheck.handle;
            if (body.shopName !== undefined) {
              patch.shopName = handleCheck.shopName;
            } else if (!existing.shopName) {
              patch.shopName = handleCheck.shopName;
            }
          } else if (body.assignedUsername !== undefined) {
            patch.assignedUsername = null;
          }
        }
        if (body.status !== undefined) {
          const status = String(body.status) as CreatorApplicationStatus;
          if (!(CREATOR_APPLICATION_STATUSES as readonly string[]).includes(status)) {
            return res.status(400).json({ error: "Invalid status." });
          }
          if (existing.creatorId && status !== "accepted") {
            const [linked] = await db
              .select({ id: creators.id, status: creators.status })
              .from(creators)
              .where(eq(creators.id, existing.creatorId))
              .limit(1);
            if (linked && applicationStatusForCreatorStatus(linked.status) === "accepted") {
              return res.status(400).json({
                error:
                  "This applicant is already onboarded. Application status stays accepted — change the creator from Manage.",
              });
            }
          }
          patch.status = status;
          patch.reviewedAt = new Date();
          patch.reviewedBy = req.shopDomain || req.user?.claims?.sub || "admin";
        }

        if (body.socials !== undefined) {
          const socials = sanitizeCreatorSocials(body.socials);
          patch.socials = socials;
          if (socials[0]) {
            patch.socialPlatform = socials[0].platform;
            patch.socialUsername = socials[0].username;
            patch.socialUrl = socials[0].url;
          }
        }

        const [updated] = await db
          .update(creatorApplications)
          .set(patch)
          .where(eq(creatorApplications.id, existing.id))
          .returning();

        const nextHandle = typeof patch.assignedUsername === "string" ? patch.assignedUsername : null;
        if (existing.creatorId && nextHandle) {
          const [linked] = await db
            .select({ id: creators.id, username: creators.username })
            .from(creators)
            .where(eq(creators.id, existing.creatorId))
            .limit(1);
          if (linked && linked.username !== nextHandle) {
            await renameCreatorHandle({
              creatorId: linked.id,
              currentUsername: linked.username,
              nextHandle,
              applicationId: existing.id,
            });
          }
        }

        res.json({ application: updated });
      } catch (e: any) {
        console.error("[creators] patch application failed:", e);
        res.status(500).json({ error: e?.message || "Failed to update application" });
      }
    },
  );

  app.post(
    "/api/platform/creators/applications/:id/notes",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const body = String(req.body?.body || "").trim();
      if (!body) return res.status(400).json({ error: "Note body is required." });
      const [existing] = await db
        .select()
        .from(creatorApplications)
        .where(eq(creatorApplications.id, req.params.id))
        .limit(1);
      if (!existing) return res.status(404).json({ error: "Application not found" });
      const [note] = await db
        .insert(creatorNotes)
        .values({
          applicationId: existing.id,
          creatorId: existing.creatorId,
          author: req.shopDomain || "admin",
          body,
        })
        .returning();
      res.status(201).json({ note });
    },
  );

  /**
   * Accept application → create creators row (onboarding) + link application.
   * Emails are logged; sent only when CREATOR_EMAILS_ENABLED=true.
   */
  app.post(
    "/api/platform/creators/applications/:id/start-onboarding",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const [appRow] = await db
          .select()
          .from(creatorApplications)
          .where(eq(creatorApplications.id, req.params.id))
          .limit(1);
        if (!appRow) return res.status(404).json({ error: "Application not found" });
        if (appRow.creatorId) {
          return res.status(400).json({ error: "Creator already created for this application." });
        }

        const suggestedRaw = String(
          req.body?.username ||
            req.body?.shopName ||
            appRow.assignedUsername ||
            appRow.shopName ||
            "",
        );
        const handleCheck = await resolveCreatorHandleAvailability({
          rawName: suggestedRaw,
          excludeApplicationId: appRow.id,
          excludeCreatorId: appRow.creatorId,
        });
        if (!handleCheck.ok) {
          return res.status(handleCheck.status).json({
            error:
              handleCheck.code === "CREATOR_HANDLE_INVALID"
                ? "Assign a unique shop name before starting onboarding. The URL uses the shop name, not the personal name."
                : handleCheck.error,
            code: handleCheck.code,
            handle: handleCheck.handle,
            takenHandle: handleCheck.takenHandle ?? null,
          });
        }
        const suggested = handleCheck.handle;
        const publicShopName = sanitizeCreatorShopName(appRow.shopName) || handleCheck.shopName;

        const creatorType = appRow.hasShopifyStore ? "shopify_merchant" : "creator";
        const displayName = `${appRow.firstName} ${appRow.lastName}`.trim();

        const [creator] = await db
          .insert(creators)
          .values({
            username: suggested,
            subdomain: suggested,
            displayName,
            branding: mergeCreatorBranding(null, { shopName: publicShopName }),
            email: appRow.email,
            firstName: appRow.firstName,
            lastName: appRow.lastName,
            socialPlatform: appRow.socialPlatform,
            socialUsername: appRow.socialUsername,
            socialUrl: appRow.socialUrl,
            socials: parseCreatorSocials(appRow.socials, {
              platform: appRow.socialPlatform,
              username: appRow.socialUsername,
              url: appRow.socialUrl,
            }),
            followerCount: appRow.followerCount,
            niche: appRow.niche,
            audienceDescription: appRow.audienceDescription,
            status: "onboarding",
            creatorType,
            shopDomain: null,
            onboardingStatus: "in_progress",
            freeGensPerCustomer: DEFAULT_CREATOR_FREE_GENS_PER_CUSTOMER,
            monthlyGenerationAllowance: DEFAULT_CREATOR_MONTHLY_GENERATION_ALLOWANCE,
            applicationId: appRow.id,
            ...referralFlatPayoutDefaults({
              applyTrack: appRow.applyTrack,
              hasShopifyStore: appRow.hasShopifyStore,
            }),
          })
          .returning();

        const [updatedApp] = await db
          .update(creatorApplications)
          .set({
            status: "accepted",
            assignedUsername: suggested,
            shopName: publicShopName,
            creatorId: creator.id,
            reviewedAt: new Date(),
            reviewedBy: req.shopDomain || "admin",
            updatedAt: new Date(),
          })
          .where(eq(creatorApplications.id, appRow.id))
          .returning();

        invalidateCreatorHostCache(suggested);
        await syncLinkedApplicationFromCreator(creator);
        void queueCreatorEmail({
          creatorId: creator.id,
          templateKey: "application_accepted",
          applicationId: appRow.id,
        }).catch(() => {});
        res.status(201).json({ creator, application: updatedApp });
      } catch (e: any) {
        console.error("[creators] start-onboarding failed:", e);
        res.status(500).json({ error: e?.message || "Failed to start onboarding" });
      }
    },
  );

  app.get("/api/platform/creators", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    const status = String(req.query.status || "").trim();
    const where =
      status && (CREATOR_STATUSES as readonly string[]).includes(status)
        ? eq(creators.status, status)
        : undefined;
    const rows = await db
      .select()
      .from(creators)
      .where(where)
      .orderBy(desc(creators.createdAt))
      .limit(500);

    // Last-30d rollup summary for admin table (attribution + money).
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - 30);
    const sinceDay = utcDayKey(since);
    const money = await db
      .select({
        creatorId: creatorDailyStats.creatorId,
        visitors: sql<number>`coalesce(sum(${creatorDailyStats.visitors}), 0)::int`,
        generations: sql<number>`coalesce(sum(${creatorDailyStats.generations}), 0)::int`,
        atcCount: sql<number>`coalesce(sum(${creatorDailyStats.atcCount}), 0)::int`,
        orders: sql<number>`coalesce(sum(${creatorDailyStats.orders}), 0)::int`,
        grossCents: sql<number>`coalesce(sum(${creatorDailyStats.grossCents}), 0)::int`,
        productProfitCents: sql<number>`coalesce(sum(${creatorDailyStats.productProfitCents}), 0)::int`,
        netContributionCents: sql<number>`coalesce(sum(${creatorDailyStats.netContributionCents}), 0)::int`,
      })
      .from(creatorDailyStats)
      .where(sql`${creatorDailyStats.day} >= ${sinceDay}`)
      .groupBy(creatorDailyStats.creatorId);
    const payoutRows = await db
      .select({
        creatorId: creatorOrders.creatorId,
        payoutCents: sql<number>`coalesce(sum(${creatorOrders.creatorShareCents}), 0)::int`,
      })
      .from(creatorOrders)
      .where(gte(creatorOrders.createdAt, since))
      .groupBy(creatorOrders.creatorId);
    const payoutById = new Map(payoutRows.map((row) => [row.creatorId, Number(row.payoutCents) || 0]));
    const byId = new Map(money.map((m) => [m.creatorId, m]));
    const gauges = await trafficGaugesByCreator().catch((e: any) => {
      console.warn("[platform creators] traffic floor:", e?.message || e);
      return new Map();
    });
    const codes = await ensureCreatorDiscountCodes(
      rows.map((c) => ({
        id: c.id,
        username: c.username,
        discountCode: c.discountCode,
        discountShopifyIds: c.discountShopifyIds,
      })),
    ).catch((e: any) => {
      console.warn("[platform creators] discount codes:", e?.message || e);
      return new Map<string, string | null>();
    });

    res.json({
      creators: rows.map((c) => {
        const m = byId.get(c.id);
        return {
          ...sanitizeCreatorForAdmin(c),
          discountCode: codes.get(c.id) ?? c.discountCode ?? null,
          stats30d: {
            visitors: m?.visitors ?? 0,
            generations: m?.generations ?? 0,
            atcCount: m?.atcCount ?? 0,
            orders: m?.orders ?? 0,
            grossCents: m?.grossCents ?? 0,
            productProfitCents: m?.productProfitCents ?? 0,
            netContributionCents: m?.netContributionCents ?? 0,
            payoutCents: payoutById.get(c.id) ?? 0,
          },
          trafficGauge: gauges.get(c.id) || {
            generations: 0,
            orders: 0,
            floor: referredTrafficFloor(0),
            warning: false,
          },
        };
      }),
    });
  });

  app.get("/api/platform/creators/config", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    res.json({
      enabled: isCreatorMarketplaceEnabled(),
      platformShopDomain: getCreatorPlatformShopDomain(),
      storefrontTokenConfigured: !!getCreatorPlatformStorefrontToken(),
      aiGenerationCostUsd: await getAiGenerationCostUsd(),
      emailsEnabled: isCreatorEmailsEnabled(),
      applicationCount: (
        await db.select({ n: sql<number>`count(*)::int` }).from(creatorApplications)
      )[0]?.n ?? 0,
      creatorCount: (
        await db.select({ n: sql<number>`count(*)::int` }).from(creators)
      )[0]?.n ?? 0,
    });
  });

  /** Admin: Creator Network leaderboard (full board — never expose on public/portal). */
  app.get(
    "/api/platform/creators/leaderboard",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const { getLeaderboard, isCreatorRankPeriodType, runCreatorRankSnapshots } =
          await import("../creator-rankings");
        const periodTypeRaw = String(req.query.periodType || "monthly");
        const periodType = isCreatorRankPeriodType(periodTypeRaw) ? periodTypeRaw : "monthly";
        await runCreatorRankSnapshots().catch(() => {});
        const board = await getLeaderboard({
          periodType,
          periodKey: req.query.periodKey ? String(req.query.periodKey) : undefined,
          limit: parseInt(String(req.query.limit || "50"), 10) || 50,
        });
        res.json(board);
      } catch (e: any) {
        console.error("[platform creators] leaderboard failed:", e);
        res.status(500).json({ error: "Failed to load leaderboard" });
      }
    },
  );

  app.get("/api/platform/creators/monthly-report", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    try {
      const { buildCreatorMonthReport, currentUtcMonthKey } = await import(
        "../creator-monthly-report"
      );
      const month = String(req.query.month || currentUtcMonthKey());
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ error: "month must be YYYY-MM" });
      }
      const report = await buildCreatorMonthReport(month);
      res.json(report);
    } catch (e: any) {
      console.error("[platform creators] monthly report failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load monthly report" });
    }
  });

  app.post("/api/platform/creators/monthly-report/send", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    try {
      const { runCreatorMonthlyReport, previousUtcMonthKey } = await import(
        "../creator-monthly-report"
      );
      const month = String(req.body?.month || previousUtcMonthKey());
      const result = await runCreatorMonthlyReport({ force: true, month });
      res.json(result);
    } catch (e: any) {
      console.error("[platform creators] monthly report send failed:", e);
      res.status(500).json({ error: e?.message || "Failed to send monthly report" });
    }
  });

  /** Public: assigned customizer pages for a creator storefront. */
  app.get("/api/creators/storefront/:username/pages", async (req, res) => {
    if (!isCreatorMarketplaceEnabled()) {
      return res.status(404).json({ error: "Creator Marketplace is not enabled." });
    }
    try {
      const username = normalizeCreatorUsername(req.params.username);
      if (!username) return res.status(404).json({ error: "Creator storefront not found." });
      const creator = await lookupCreatorByUsername(username);
      if (!creator) {
        return res.status(404).json({ error: "Creator storefront not found." });
      }
      const visible = ["onboarding", "active_beta", "partner"].includes(creator.status);
      if (!visible) {
        return res.status(404).json({ error: "Creator storefront not found." });
      }

      const links = await db
        .select()
        .from(creatorCustomizerPages)
        .where(
          and(
            eq(creatorCustomizerPages.creatorId, creator.id),
            eq(creatorCustomizerPages.enabled, true),
          ),
        )
        .orderBy(asc(creatorCustomizerPages.sortOrder), asc(creatorCustomizerPages.id));

      if (links.length === 0) {
        return res.json({
          platformShopDomain: getCreatorPlatformShopDomain(),
          shipCountry: (req as { shipCountry?: string }).shipCountry || "US",
          shipCountrySource: (req as { shipCountrySource?: string }).shipCountrySource || "default",
          pages: [],
        });
      }

      const pageIds = links.map((l) => l.customizerPageId);
      const pages = await db
        .select()
        .from(customizerPages)
        .where(inArray(customizerPages.id, pageIds));
      const byId = new Map(pages.map((p) => [p.id, p]));
      const typeIds = [
        ...new Set(
          pages
            .map((p) => p.productTypeId)
            .filter((id): id is number => typeof id === "number" && id > 0),
        ),
      ];
      const types =
        typeIds.length === 0
          ? []
          : await db
              .select({
                id: productTypes.id,
                baseMockupImages: productTypes.baseMockupImages,
              })
              .from(productTypes)
              .where(inArray(productTypes.id, typeIds));
      const imageByType = new Map(
        types.map((t) => [t.id, primaryMockupUrl(t.baseMockupImages)]),
      );

      const shipCountry =
        (req as { shipCountry?: string }).shipCountry || "US";
      const shipCountrySource =
        (req as { shipCountrySource?: string }).shipCountrySource || "default";

      const out = links
        .map((link) => {
          const page = byId.get(link.customizerPageId);
          if (!page || page.status === "disabled") return null;
          // Never list a product at $0.00 — Shopify fallbacks must not reach the catalog.
          if (!hasPositiveRetailPrice(page.baseProductPrice)) return null;
          return {
            id: link.id,
            customizerPageId: page.id,
            handle: page.handle,
            title: link.titleOverride || page.title,
            description: link.descriptionOverride || null,
            baseProductTitle: page.baseProductTitle,
            baseProductPrice: displayRetailPrice(page.baseProductPrice),
            productTypeId: page.productTypeId,
            imageUrl: page.productTypeId ? imageByType.get(page.productTypeId) || null : null,
            sortOrder: link.sortOrder,
          };
        })
        .filter(Boolean);

      const listedTypeIds = [
        ...new Set(
          (out as Array<{ productTypeId: number | null }>)
            .map((p) => p.productTypeId)
            .filter((id): id is number => typeof id === "number" && id > 0),
        ),
      ];
      let hidden = new Set<number>();
      if (listedTypeIds.length > 0) {
        const { productTypeIdsHiddenForCountry } = await import("../shipping-size-coverage");
        hidden = await productTypeIdsHiddenForCountry(shipCountry, listedTypeIds);
      }
      const visiblePages = (out as Array<{ productTypeId: number | null }>).filter(
        (p) => p.productTypeId == null || !hidden.has(p.productTypeId),
      );

      res.json({
        platformShopDomain: getCreatorPlatformShopDomain(),
        shipCountry,
        shipCountrySource,
        pages: visiblePages,
      });
    } catch (e: any) {
      console.error("[creators] storefront pages failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load pages" });
    }
  });

  /**
   * Visitor identity for creator artwork: the browser's own creator session id
   * (possession) plus — only when proven by the shared storefront identity rule —
   * the customer's designs. A claimed customerId alone never lists or unlinks.
   */
  async function creatorVisitorIdentity(req: any, claimedCustomerId: string) {
    const { resolveCreatorVisitorCustomer } = await import("../storefront-identity");
    return resolveCreatorVisitorCustomer(req, getCreatorPlatformShopDomain(), claimedCustomerId);
  }

  /** Recent completed artwork for this visitor — optional reuse on any product. */
  app.get("/api/creators/storefront/:username/recent-designs", async (req, res) => {
    if (!marketplaceGate(res)) return;
    try {
      const sessionId = String(req.query.sessionId || "").trim();
      const visitor = await creatorVisitorIdentity(req, String(req.query.customerId || "").trim());
      if (!visitor.ok) return res.status(visitor.status).json({ error: visitor.error });
      const customerId = visitor.customerId ?? "";
      if (!sessionId && !customerId) {
        return res.json({ designs: [], count: 0, limit: CREATOR_ARTWORK_LIMIT });
      }
      const creatorId = await resolveCreatorId({
        creatorUsername: req.params.username,
        shop: getCreatorPlatformShopDomain(),
        requirePlatformShop: false,
      });
      if (!creatorId) return res.status(404).json({ error: "Creator not found." });
      const designs = await listCreatorArtworks(
        { creatorId, sessionId, customerId },
        CREATOR_ARTWORK_LIMIT,
      );
      res.json({
        designs,
        count: designs.length,
        limit: CREATOR_ARTWORK_LIMIT,
      });
    } catch (e: any) {
      console.error("[creators] recent-designs failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load recent designs" });
    }
  });

  /** Unlink a visitor artwork so it no longer appears in Your Artwork. */
  app.delete("/api/creators/storefront/:username/recent-designs/:jobId", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `recent-design-delete:${clientIpFromReq(req)}`,
      limit: 60,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Rate limited." });
    }
    try {
      const sessionId = String(req.query.sessionId || req.body?.sessionId || "").trim();
      const visitor = await creatorVisitorIdentity(
        req,
        String(req.query.customerId || req.body?.customerId || "").trim(),
      );
      if (!visitor.ok) return res.status(visitor.status).json({ error: visitor.error });
      const customerId = visitor.customerId ?? "";
      if (!sessionId && !customerId) {
        return res.status(400).json({ error: "sessionId or customerId is required." });
      }
      const creatorId = await resolveCreatorId({
        creatorUsername: req.params.username,
        shop: getCreatorPlatformShopDomain(),
        requirePlatformShop: false,
      });
      if (!creatorId) return res.status(404).json({ error: "Creator not found." });
      const result = await unlinkCreatorArtwork(
        { creatorId, sessionId, customerId },
        String(req.params.jobId || ""),
      );
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      res.json({ deleted: true });
    } catch (e: any) {
      console.error("[creators] recent-designs delete failed:", e);
      res.status(500).json({ error: e?.message || "Failed to delete design" });
    }
  });

  /** Latest completed artwork for this visitor. */
  app.get("/api/creators/storefront/:username/latest-design", async (req, res) => {
    if (!marketplaceGate(res)) return;
    try {
      const sessionId = String(req.query.sessionId || "").trim();
      if (!sessionId) return res.json({ artworkUrl: null });
      const creatorId = await resolveCreatorId({
        creatorUsername: req.params.username,
        shop: getCreatorPlatformShopDomain(),
        requirePlatformShop: false,
      });
      if (!creatorId) return res.status(404).json({ error: "Creator not found." });
      const [job] = await db
        .select({
          artworkUrl: generationJobs.designImageUrl,
          jobId: generationJobs.id,
        })
        .from(generationJobs)
        .where(
          and(
            eq(generationJobs.creatorId, creatorId),
            eq(generationJobs.creatorSessionId, sessionId),
            eq(generationJobs.status, "complete"),
          ),
        )
        .orderBy(desc(generationJobs.createdAt))
        .limit(1);
      res.json({
        artworkUrl: job?.artworkUrl || null,
        jobId: job?.jobId || null,
      });
    } catch (e: any) {
      console.error("[creators] latest-design failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load latest design" });
    }
  });

  /** Upsert creator visitor session (UTM / referrer). Returns sessionId. */
  app.post("/api/creators/analytics/session", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `analytics-session:${clientIpFromReq(req)}`,
      limit: 120,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Rate limited." });
    }
    try {
      const body = req.body ?? {};
      const creatorId = await resolveCreatorId({
        creatorId: body.creatorId,
        creatorUsername: body.creatorUsername,
        shop: body.shop || getCreatorPlatformShopDomain(),
        requirePlatformShop: false,
      });
      if (!creatorId) return res.status(404).json({ error: "Creator not found." });

      const result = await upsertCreatorSession({
        creatorId,
        sessionId: body.sessionId ? String(body.sessionId) : null,
        landingPath: body.landingPath ? String(body.landingPath).slice(0, 500) : null,
        referrer: body.referrer ? String(body.referrer).slice(0, 500) : null,
        utmSource: body.utmSource ? String(body.utmSource).slice(0, 120) : null,
        utmMedium: body.utmMedium ? String(body.utmMedium).slice(0, 120) : null,
        utmCampaign: body.utmCampaign ? String(body.utmCampaign).slice(0, 120) : null,
        utmContent: body.utmContent ? String(body.utmContent).slice(0, 120) : null,
        userAgent: req.get("user-agent"),
      });
      res.json(result);
    } catch (e: any) {
      console.error("[creators] analytics session failed:", e);
      res.status(500).json({ error: e?.message || "Failed to upsert session" });
    }
  });

  /** Record a creator attribution event (page_view, customizer_open, …). */
  app.post("/api/creators/analytics/event", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `analytics-event:${clientIpFromReq(req)}`,
      limit: 600,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Rate limited." });
    }
    try {
      const body = req.body ?? {};
      const eventType = String(body.eventType || "");
      if (!isCreatorEventType(eventType)) {
        return res.status(400).json({ error: "Invalid eventType." });
      }
      const creatorId = await resolveCreatorId({
        creatorId: body.creatorId,
        creatorUsername: body.creatorUsername,
        shop: body.shop || getCreatorPlatformShopDomain(),
        requirePlatformShop: false,
      });
      if (!creatorId) return res.status(404).json({ error: "Creator not found." });

      let sessionId = body.sessionId ? String(body.sessionId) : null;
      if (!sessionId) {
        const s = await upsertCreatorSession({
          creatorId,
          userAgent: req.get("user-agent"),
          landingPath: body.path ? String(body.path).slice(0, 500) : null,
        });
        sessionId = s.sessionId;
      }

      await recordCreatorEvent({
        creatorId,
        sessionId,
        eventType,
        customizerPageId: body.customizerPageId ? String(body.customizerPageId) : null,
        productTypeId:
          body.productTypeId != null && Number.isFinite(Number(body.productTypeId))
            ? Number(body.productTypeId)
            : null,
        generationJobId: body.generationJobId ? String(body.generationJobId) : null,
        stylePreset: body.stylePreset ? String(body.stylePreset).slice(0, 120) : null,
        metadata:
          body.metadata && typeof body.metadata === "object"
            ? (body.metadata as Record<string, unknown>)
            : body.path
              ? { path: String(body.path).slice(0, 500) }
              : null,
      });

      res.json({ ok: true, sessionId });
    } catch (e: any) {
      console.error("[creators] analytics event failed:", e);
      res.status(500).json({ error: e?.message || "Failed to record event" });
    }
  });

  /** List Studio Credit packs available on the creator storefront. */
  app.get("/api/creators/credits/packs", async (_req, res) => {
    if (!marketplaceGate(res)) return;
    try {
      const { listCreatorPacksForSale } = await import("../creator-packs");
      const packs = await listCreatorPacksForSale();
      res.json({
        packs: packs.map((p) => ({
          packId: p.packId,
          credits: p.credits,
          priceInCents: p.priceInCents,
          label: p.label,
        })),
        storefrontReady: isCreatorStorefrontConfigured(),
      });
    } catch (e: any) {
      console.error("[creators] list packs failed:", e);
      res.status(500).json({ error: e?.message || "Failed to list packs" });
    }
  });

  /**
   * Create Shopify checkout for a generation credit pack (platform shop).
   * Credits are granted on orders/paid via creator-packs grant.
   */
  app.post("/api/creators/credits/checkout", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `pack-checkout:${clientIpFromReq(req)}`,
      limit: 30,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Too many checkout attempts. Try again later." });
    }
    try {
      if (!isCreatorStorefrontConfigured()) {
        return res.status(503).json({
          error: "CREATOR_STOREFRONT_NOT_CONFIGURED",
          message:
            "Set CREATOR_PLATFORM_SHOP_DOMAIN and CREATOR_STOREFRONT_API_TOKEN on Railway staging.",
        });
      }
      const body = req.body ?? {};
      const { createCreatorPackCheckout } = await import("../creator-packs");
      const result = await createCreatorPackCheckout({
        packId: String(body.packId || ""),
        creatorUsername: String(body.creatorUsername || ""),
        customerId: String(body.customerId || ""),
        creatorSessionId: body.creatorSessionId ? String(body.creatorSessionId) : null,
        returnUrl: body.creatorReturnUrl ? String(body.creatorReturnUrl) : null,
      });
      res.json({
        success: true,
        checkoutUrl: result.checkoutUrl,
        cartId: result.cartId,
        pack: result.pack,
        platformShopDomain: getCreatorPlatformShopDomain(),
      });
    } catch (e: any) {
      console.error("[creators] pack checkout failed:", e);
      const msg = e?.message || "Failed to create pack checkout";
      const status =
        /required|Unknown|Invalid|not found|not accepting/i.test(msg) ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  /**
   * Add a line to the creator's Storefront API cart (or create one).
   * Returns checkoutUrl but does not require the client to redirect — shoppers
   * can keep designing and add more products first.
   */
  app.post("/api/creators/cart/checkout", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `cart-checkout:${clientIpFromReq(req)}`,
      limit: 60,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Too many checkout attempts. Try again later." });
    }
    try {
      if (!isCreatorStorefrontConfigured()) {
        return res.status(503).json({
          error: "CREATOR_STOREFRONT_NOT_CONFIGURED",
          message:
            "Set CREATOR_PLATFORM_SHOP_DOMAIN and CREATOR_STOREFRONT_API_TOKEN on Railway staging.",
        });
      }

      const body = req.body ?? {};
      const username = normalizeCreatorUsername(String(body.creatorUsername || ""));
      const variantId = String(body.variantId || "").trim();
      if (!username || !variantId) {
        return res.status(400).json({ error: "creatorUsername and variantId are required." });
      }

      const { assertPublicCreatorApiContext } = await import("../creator-host");
      const asserted = await assertPublicCreatorApiContext({
        shop: getCreatorPlatformShopDomain(),
        creatorUsername: username,
        requirePlatformShop: true,
      });
      if (!asserted.ok) {
        return res.status(asserted.status).json({ error: asserted.error });
      }
      const creator = asserted.creator;

      const props = (body.properties && typeof body.properties === "object"
        ? body.properties
        : {}) as Record<string, string>;

      const returnAttrs = creatorReturnCheckoutAttributes(
        creator,
        body.creatorReturnUrl ? String(body.creatorReturnUrl) : null,
      );
      const attributes: Array<{ key: string; value: string }> = [
        { key: "_creator_id", value: creator.id },
        { key: "_creator_username", value: creator.username },
        ...returnAttrs,
      ];
      if (body.creatorSessionId) {
        attributes.push({ key: "_creator_session", value: String(body.creatorSessionId) });
      }
      for (const [key, value] of Object.entries(props)) {
        if (!key || value == null) continue;
        attributes.push({ key, value: String(value) });
      }

      const { normalizeMyshopifyShopDomain } = await import("../shopDomain");
      const platformShop = normalizeMyshopifyShopDomain(getCreatorPlatformShopDomain());
      const installation = platformShop
        ? await storage.getShopifyInstallationByShop(platformShop)
        : undefined;
      if (installation?.accessToken && platformShop) {
        const numericVid = String(variantId).replace(/\D/g, "");
        if (numericVid) {
          try {
            const priceRes = await fetch(
              `https://${platformShop}/admin/api/2025-10/variants/${numericVid}.json?fields=id,price`,
              { headers: { "X-Shopify-Access-Token": installation.accessToken } },
            );
            if (priceRes.ok) {
              const priced = await priceRes.json();
              const dollars = parseFloat(String(priced?.variant?.price ?? "0"));
              if (!(dollars > 0)) {
                return res.status(400).json({
                  error: "PRICES_REQUIRED",
                  message: "This product is still $0.00. Set retail prices before adding to cart.",
                });
              }
            }
          } catch (priceErr: any) {
            console.warn("[creators] checkout price guard skipped:", priceErr?.message || priceErr);
          }
        }
        try {
          await ensureVariantPublishedForStorefrontApi(
            platformShop,
            installation.accessToken,
            variantId,
          );
        } catch (pubErr: any) {
          console.warn(
            "[creators] checkout publish-before-cart failed:",
            pubErr?.message || pubErr,
          );
        }
      }

      const existingCartId = String(body.cartId || "").trim();
      const addOrCreate = async () => {
        if (existingCartId) {
          try {
            return await addLinesToCreatorCart({
              cartId: existingCartId,
              variantId,
              quantity: Number(body.quantity) || 1,
              attributes,
              cartAttributes: returnAttrs,
            });
          } catch (addErr: any) {
            console.warn(
              "[creators] cartLinesAdd failed, creating a new cart:",
              addErr?.message || addErr,
            );
          }
        }
        return createCreatorCheckoutCart({
          variantId,
          quantity: Number(body.quantity) || 1,
          attributes,
          cartAttributes: returnAttrs,
        });
      };

      let cart: Awaited<ReturnType<typeof createCreatorCheckoutCart>>;
      try {
        cart = await addOrCreate();
      } catch (cartErr: any) {
        const msg = String(cartErr?.message || "");
        if (installation?.accessToken && platformShop && isMerchandiseMissingError(msg)) {
          try {
            await ensureVariantPublishedForStorefrontApi(
              platformShop,
              installation.accessToken,
              variantId,
            );
            cart = await addOrCreate();
          } catch (retryErr: any) {
            const retryMsg = String(retryErr?.message || "");
            throw new Error(
              isMerchandiseMissingError(retryMsg)
                ? creatorMerchandiseMissingMessage()
                : retryMsg,
            );
          }
        } else {
          throw cartErr;
        }
      }

      const sessionId = body.creatorSessionId ? String(body.creatorSessionId) : null;
      void recordCreatorEvent({
        creatorId: creator.id,
        sessionId,
        eventType: "atc",
        generationJobId: props._appai_job_id || null,
        metadata: { variantId, cartId: cart.cartId, itemCount: cart.itemCount },
      }).catch(() => {});

      res.json({
        success: true,
        cartId: cart.cartId,
        checkoutUrl: cart.checkoutUrl,
        shopCartUrl: cart.shopCartUrl,
        itemCount: cart.itemCount,
        lines: cart.lines,
        platformShopDomain: getCreatorPlatformShopDomain(),
      });
    } catch (e: any) {
      console.error("[creators] cart checkout failed:", e);
      const raw = String(e?.message || "Failed to create checkout cart");
      res.status(500).json({
        error: isMerchandiseMissingError(raw) ? creatorMerchandiseMissingMessage() : raw,
      });
    }
  });

  app.post("/api/creators/cart/stamp-aop-pl", async (req, res) => {
    if (!marketplaceGate(res)) return;
    try {
      if (!isCreatorStorefrontConfigured()) {
        return res.status(503).json({ error: "CREATOR_STOREFRONT_NOT_CONFIGURED" });
      }
      const username = normalizeCreatorUsername(String(req.body?.creatorUsername || ""));
      const cartId = String(req.body?.cartId || "").trim();
      const jobId = String(req.body?.jobId || "").trim();
      const snapshot = String(req.body?.snapshot || "").trim();
      if (!username || !cartId || !jobId || !snapshot) {
        return res.status(400).json({ error: "creatorUsername, cartId, jobId, and snapshot are required." });
      }
      const { assertPublicCreatorApiContext } = await import("../creator-host");
      const asserted = await assertPublicCreatorApiContext({
        shop: getCreatorPlatformShopDomain(),
        creatorUsername: username,
        requirePlatformShop: true,
      });
      if (!asserted.ok) {
        return res.status(asserted.status).json({ error: asserted.error });
      }
      const cart = await getCreatorCart(cartId);
      if (!cart) return res.status(404).json({ error: "Cart not found" });
      const line = cart.lines.find((l) => String(l.jobId || "") === jobId);
      if (!line) return res.status(404).json({ error: "Cart line not found for job" });
      const nextAttrs = [
        ...line.attributes.filter(
          (a) => a.key !== LINE_AOP_PENDING_KEY && a.key !== LINE_AOP_PANELS_KEY,
        ),
        { key: LINE_AOP_PANELS_KEY, value: snapshot },
      ];
      const updated = await updateCreatorCartLineAttributes({
        cartId,
        lines: [{ lineId: line.id, attributes: nextAttrs }],
      });
      res.json({
        success: true,
        cartId: updated.cartId,
        itemCount: updated.itemCount,
        lines: updated.lines,
      });
    } catch (e: any) {
      console.error("[creators] stamp-aop-pl failed:", e);
      res.status(500).json({ error: e?.message || "Failed to stamp print files" });
    }
  });

  app.get("/api/creators/cart", async (req, res) => {
    if (!marketplaceGate(res)) return;
    try {
      if (!isCreatorStorefrontConfigured()) {
        return res.status(503).json({
          error: "CREATOR_STOREFRONT_NOT_CONFIGURED",
          message:
            "Set CREATOR_PLATFORM_SHOP_DOMAIN and CREATOR_STOREFRONT_API_TOKEN on Railway staging.",
        });
      }
      const username = normalizeCreatorUsername(String(req.query.creatorUsername || ""));
      const cartId = String(req.query.cartId || "").trim();
      if (!username || !cartId) {
        return res.status(400).json({ error: "creatorUsername and cartId are required." });
      }
      const { assertPublicCreatorApiContext } = await import("../creator-host");
      const asserted = await assertPublicCreatorApiContext({
        shop: getCreatorPlatformShopDomain(),
        creatorUsername: username,
        requirePlatformShop: true,
      });
      if (!asserted.ok) {
        return res.status(asserted.status).json({ error: asserted.error });
      }
      const cart = await getCreatorCart(cartId);
      if (!cart) {
        return res.status(404).json({ error: "Cart not found" });
      }
      const cleaned = await hideBuyerFacingCreatorCartProperties(cart);
      const enriched = await enrichCreatorCartPrintFiles(cleaned);
      res.json({
        success: true,
        cartId: enriched.cartId,
        checkoutUrl: enriched.checkoutUrl,
        shopCartUrl: enriched.shopCartUrl,
        itemCount: enriched.itemCount,
        lines: enriched.lines,
      });
    } catch (e: any) {
      console.error("[creators] cart fetch failed:", e);
      res.status(500).json({ error: e?.message || "Failed to load cart" });
    }
  });

  /** Swap shared shadow variants so Shopify checkout shows each line's mockup. */
  app.post("/api/creators/cart/prepare-checkout", async (req, res) => {
    if (!marketplaceGate(res)) return;
    try {
      if (!isCreatorStorefrontConfigured()) {
        return res.status(503).json({
          error: "CREATOR_STOREFRONT_NOT_CONFIGURED",
          message:
            "Set CREATOR_PLATFORM_SHOP_DOMAIN and CREATOR_STOREFRONT_API_TOKEN on Railway staging.",
        });
      }
      const username = normalizeCreatorUsername(String(req.body?.creatorUsername || ""));
      const cartId = String(req.body?.cartId || "").trim();
      if (!username || !cartId) {
        return res.status(400).json({ error: "creatorUsername and cartId are required." });
      }
      const { assertPublicCreatorApiContext } = await import("../creator-host");
      const asserted = await assertPublicCreatorApiContext({
        shop: getCreatorPlatformShopDomain(),
        creatorUsername: username,
        requirePlatformShop: true,
      });
      if (!asserted.ok) {
        return res.status(asserted.status).json({ error: asserted.error });
      }
      const { normalizeMyshopifyShopDomain } = await import("../shopDomain");
      const platformShop = normalizeMyshopifyShopDomain(getCreatorPlatformShopDomain());
      const installation = platformShop
        ? await storage.getShopifyInstallationByShop(platformShop)
        : undefined;
      let cart = await getCreatorCart(cartId);
      if (!cart) {
        return res.status(404).json({ error: "Cart not found" });
      }
      if (installation?.accessToken && platformShop) {
        cart =
          (await repairCreatorCartShadowVariants({
            shop: platformShop,
            accessToken: installation.accessToken,
            cartId,
          })) || cart;
      }
      cart = await hideBuyerFacingCreatorCartProperties(cart);
      const pendingLines = cart.lines.filter((line) => {
        const pending = line.attributes.some(
          (a) => a.key === LINE_AOP_PENDING_KEY && String(a.value || "").trim(),
        );
        const stamped = line.attributes.some(
          (a) => a.key === LINE_AOP_PANELS_KEY && String(a.value || "").trim(),
        );
        return pending && !stamped;
      });
      if (pendingLines.length > 0) {
        const stamped = [];
        for (const line of pendingLines) {
          const nextAttrs = await attachAopPanelSnapshotToLineAttributes(line.attributes);
          const ready = nextAttrs.some(
            (a) => a.key === LINE_AOP_PANELS_KEY && String(a.value || "").trim(),
          );
          if (ready) {
            stamped.push({
              lineId: line.id,
              attributes: nextAttrs.filter((a) => a.key !== LINE_AOP_PENDING_KEY),
            });
          }
        }
        if (stamped.length > 0) {
          cart = await updateCreatorCartLineAttributes({
            cartId,
            lines: stamped,
          });
        }
        const stillPending = cart.lines.some((line) => {
          const pending = line.attributes.some(
            (a) => a.key === LINE_AOP_PENDING_KEY && String(a.value || "").trim(),
          );
          const hasSnap = line.attributes.some(
            (a) => a.key === LINE_AOP_PANELS_KEY && String(a.value || "").trim(),
          );
          return pending && !hasSnap;
        });
        if (stillPending) {
          return res.status(409).json({
            error: "PRINT_FILES_PENDING",
            message: "Print files are still finalising. Checkout unlocks when they are ready.",
          });
        }
      }
      const enriched = await enrichCreatorCartPrintFiles(cart);
      res.json({
        success: true,
        cartId: enriched.cartId,
        checkoutUrl: enriched.checkoutUrl,
        shopCartUrl: enriched.shopCartUrl,
        itemCount: enriched.itemCount,
        lines: enriched.lines,
      });
    } catch (e: any) {
      console.error("[creators] prepare-checkout failed:", e);
      res.status(500).json({ error: e?.message || "Failed to prepare checkout" });
    }
  });

  const runCreatorCartPrintifyTest = async (req: any, res: Response) => {
    const userId = req.user?.claims?.sub;
    const shop = getCreatorPlatformShopDomain();
    let merchant = userId ? await storage.getMerchantByUserId(userId) : undefined;
    if (!merchant?.printifyApiToken || !merchant.printifyShopId) {
      merchant = shop ? await storage.getMerchantByShop(shop) : undefined;
    }
    if (!merchant?.printifyApiToken || !merchant.printifyShopId) {
      return res.status(400).json({
        error: "Printify credentials are not configured for the platform shop.",
      });
    }
    const username = normalizeCreatorUsername(String(req.body?.creatorUsername || ""));
    const cartId = String(req.body?.cartId || "").trim();
    if (!username || !cartId) {
      return res.status(400).json({ error: "creatorUsername and cartId are required." });
    }
    if (!isCreatorStorefrontConfigured() || !shop) {
      return res.status(503).json({ error: "Creator storefront is not configured." });
    }
    const cart = await getCreatorCart(cartId);
    if (!cart || cart.lines.length === 0) {
      return res.status(404).json({ error: "Cart not found or empty." });
    }
    const result = await submitCreatorCartTestOrder({
      cartId: cart.cartId,
      shop,
      lines: cart.lines,
    });
    if (result.status === "failed") {
      return res.status(502).json({
        error: result.error || "Printify rejected the draft order",
        skippedReasons: result.skippedReasons,
      });
    }
    if (result.status === "skipped") {
      return res.status(400).json({
        error: result.skippedReasons.join("; ") || "No eligible cart lines for a Printify draft.",
        skippedReasons: result.skippedReasons,
      });
    }
    return res.json({
      success: true,
      draft: true,
      printifyOrderId: result.printifyOrderId,
      printFileUrls: result.printFileUrls,
      eligibleLines: result.eligibleLines,
      skippedReasons: result.skippedReasons,
      printifyOrderUrl: result.printifyOrderId
        ? `https://printify.com/app/orders/${merchant.printifyShopId}/${result.printifyOrderId}`
        : undefined,
      message:
        "Created a DRAFT Printify order from this cart. Open it to compare each line’s print file. Not sent to production.",
    });
  };

  /** Staging cart: bake every line’s placement into a Printify DRAFT (no Admin JWT). */
  app.post("/api/creators/cart/test-printify-order", async (req: any, res) => {
    if (!marketplaceGate(res)) return;
    if (!isCreatorCartPrintifyTestOpen() && !requestLooksLikeStagingHost(req)) {
      return res.status(403).json({ error: "Cart Printify test is only available on staging." });
    }
    const rl = checkCreatorRateLimit({
      key: `cart-printify-test:${clientIpFromReq(req)}`,
      limit: 8,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      return res.status(429).json({ error: "Too many cart test orders. Try again later." });
    }
    try {
      await runCreatorCartPrintifyTest(req, res);
    } catch (e: any) {
      console.error("[creators] cart test-printify-order failed:", e);
      res.status(500).json({ error: e?.message || "Failed to create cart test order" });
    }
  });

  /** Admin: bake every cart line (including per-line placement) into a Printify DRAFT. */
  app.post("/api/admin/creators/cart/test-printify-order", isAuthenticated, async (req: any, res) => {
    try {
      if (!requirePlatformAdmin(req, res)) return;
      await runCreatorCartPrintifyTest(req, res);
    } catch (e: any) {
      console.error("[creators] cart test-printify-order failed:", e);
      res.status(500).json({ error: e?.message || "Failed to create cart test order" });
    }
  });

  app.patch("/api/creators/cart/lines", async (req, res) => {
    if (!marketplaceGate(res)) return;
    const rl = checkCreatorRateLimit({
      key: `cart-lines:${clientIpFromReq(req)}`,
      limit: 120,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      return res.status(429).json({ error: "Too many cart updates. Try again later." });
    }
    try {
      if (!isCreatorStorefrontConfigured()) {
        return res.status(503).json({
          error: "CREATOR_STOREFRONT_NOT_CONFIGURED",
          message:
            "Set CREATOR_PLATFORM_SHOP_DOMAIN and CREATOR_STOREFRONT_API_TOKEN on Railway staging.",
        });
      }
      const body = req.body ?? {};
      const username = normalizeCreatorUsername(String(body.creatorUsername || ""));
      const cartId = String(body.cartId || "").trim();
      const lineId = String(body.lineId || "").trim();
      if (!username || !cartId || !lineId) {
        return res.status(400).json({ error: "creatorUsername, cartId, and lineId are required." });
      }
      if (!isCreatorCartLineId(lineId)) {
        return res.status(400).json({ error: "Invalid cart line." });
      }
      const { assertPublicCreatorApiContext } = await import("../creator-host");
      const asserted = await assertPublicCreatorApiContext({
        shop: getCreatorPlatformShopDomain(),
        creatorUsername: username,
        requirePlatformShop: true,
      });
      if (!asserted.ok) {
        return res.status(asserted.status).json({ error: asserted.error });
      }
      const remove = body.remove === true || body.quantity === 0 || body.quantity === "0";
      const cart = remove
        ? await removeCreatorCartLines({ cartId, lineIds: [lineId] })
        : await updateCreatorCartLine({
            cartId,
            lineId,
            quantity: Number(body.quantity),
          });
      const enriched = await enrichCreatorCartPrintFiles(cart);
      res.json({
        success: true,
        cartId: enriched.cartId,
        checkoutUrl: enriched.checkoutUrl,
        shopCartUrl: enriched.shopCartUrl,
        itemCount: enriched.itemCount,
        lines: enriched.lines,
      });
    } catch (e: any) {
      console.error("[creators] cart line update failed:", e);
      res.status(500).json({ error: e?.message || "Failed to update cart" });
    }
  });

  /** Admin: list customizer pages available to assign (platform shop + optional merchant shop). */
  app.get(
    "/api/platform/creators/:id/assignable-pages",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const [creator] = await db
          .select()
          .from(creators)
          .where(eq(creators.id, req.params.id))
          .limit(1);
        if (!creator) return res.status(404).json({ error: "Creator not found" });

        const platformShop = getCreatorPlatformShopDomain();
        const shops = new Set<string>();
        if (platformShop) shops.add(platformShop);
        if (creator.shopDomain) shops.add(creator.shopDomain.toLowerCase());
        // Path A: merchant may still have pages on their own shop even if shopDomain not set yet
        const merchantShop = String(req.query.merchantShop || "")
          .trim()
          .toLowerCase();
        if (merchantShop.endsWith(".myshopify.com")) shops.add(merchantShop);

        if (shops.size === 0) {
          return res.json({ pages: [], platformShopDomain: null });
        }

        const pages = await db
          .select()
          .from(customizerPages)
          .where(
            and(
              inArray(customizerPages.shop, [...shops]),
              sql`${customizerPages.status} IS DISTINCT FROM 'disabled'`,
            ),
          )
          .orderBy(asc(customizerPages.shop), asc(customizerPages.title))
          .limit(500);

        const assigned = await db
          .select()
          .from(creatorCustomizerPages)
          .where(eq(creatorCustomizerPages.creatorId, creator.id))
          .orderBy(asc(creatorCustomizerPages.sortOrder));

        res.json({
          platformShopDomain: platformShop,
          assigned,
          pages: pages.map((p) => ({
            id: p.id,
            shop: p.shop,
            handle: p.handle,
            title: p.title,
            status: p.status,
            baseProductTitle: p.baseProductTitle,
            productTypeId: p.productTypeId,
          })),
        });
      } catch (e: any) {
        console.error("[creators] assignable-pages failed:", e);
        res.status(500).json({ error: e?.message || "Failed to list pages" });
      }
    },
  );

  /** Admin: replace assigned customizer pages for a creator. */
  app.put(
    "/api/platform/creators/:id/pages",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const [creator] = await db
          .select()
          .from(creators)
          .where(eq(creators.id, req.params.id))
          .limit(1);
        if (!creator) return res.status(404).json({ error: "Creator not found" });

        const pageIds = Array.isArray(req.body?.customizerPageIds)
          ? (req.body.customizerPageIds as unknown[])
              .map((x) => String(x || "").trim())
              .filter(Boolean)
          : [];

        await db
          .delete(creatorCustomizerPages)
          .where(eq(creatorCustomizerPages.creatorId, creator.id));

        if (pageIds.length > 0) {
          await db.insert(creatorCustomizerPages).values(
            pageIds.map((customizerPageId, i) => ({
              creatorId: creator.id,
              customizerPageId,
              sortOrder: i,
              enabled: true,
            })),
          );
        }

        const assigned = await db
          .select()
          .from(creatorCustomizerPages)
          .where(eq(creatorCustomizerPages.creatorId, creator.id))
          .orderBy(asc(creatorCustomizerPages.sortOrder));

        invalidateCreatorHostCache(creator.username);
        res.json({ assigned });
      } catch (e: any) {
        console.error("[creators] set pages failed:", e);
        res.status(500).json({ error: e?.message || "Failed to assign pages" });
      }
    },
  );

  /** Admin: update creator quotas / status / shop link (Path A). */
  app.patch(
    "/api/platform/creators/:id",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const [creator] = await db
          .select()
          .from(creators)
          .where(eq(creators.id, req.params.id))
          .limit(1);
        if (!creator) return res.status(404).json({ error: "Creator not found" });

        const body = req.body ?? {};
        const patch: Partial<typeof creators.$inferInsert> = { updatedAt: new Date() };

        if (body.freeGensPerCustomer != null) {
          patch.freeGensPerCustomer = clampFreeGensPerCustomer(Number(body.freeGensPerCustomer));
        }
        if (body.monthlyGenerationAllowance != null) {
          patch.monthlyGenerationAllowance = clampMonthlyGenerationAllowance(
            Number(body.monthlyGenerationAllowance),
          );
        }
        if (body.status && (CREATOR_STATUSES as readonly string[]).includes(String(body.status))) {
          patch.status = String(body.status);
        }
        if (body.shopDomain !== undefined) {
          const d = String(body.shopDomain || "")
            .trim()
            .toLowerCase();
          patch.shopDomain = d
            ? d.endsWith(".myshopify.com")
              ? d
              : `${d.replace(/\.myshopify\.com$/i, "")}.myshopify.com`
            : null;
        }
        if (body.onboardingStatus != null) {
          patch.onboardingStatus = String(body.onboardingStatus);
        }
        if (body.username !== undefined || body.urlHandle !== undefined) {
          const rawHandle = String(body.username ?? body.urlHandle ?? "");
          const handleCheck = await resolveCreatorHandleAvailability({
            rawName: rawHandle,
            excludeCreatorId: creator.id,
            excludeApplicationId: creator.applicationId,
          });
          if (!handleCheck.ok) {
            return res.status(handleCheck.status).json({
              error: handleCheck.error,
              code: handleCheck.code,
              handle: handleCheck.handle,
              takenHandle: handleCheck.takenHandle ?? null,
            });
          }
          if (handleCheck.handle !== creator.username) {
            await renameCreatorHandle({
              creatorId: creator.id,
              currentUsername: creator.username,
              nextHandle: handleCheck.handle,
              applicationId: creator.applicationId,
            });
            patch.username = handleCheck.handle;
            patch.subdomain = handleCheck.handle;
          }
        }
        if (body.socials !== undefined) {
          const socials = sanitizeCreatorSocials(body.socials);
          patch.socials = socials;
          if (socials[0]) {
            patch.socialPlatform = socials[0].platform;
            patch.socialUsername = socials[0].username;
            patch.socialUrl = socials[0].url;
          } else {
            patch.socialPlatform = null;
            patch.socialUsername = null;
            patch.socialUrl = null;
          }
        }
        if (body.displayName != null) {
          const dn = String(body.displayName || "").trim();
          if (dn) patch.displayName = dn.slice(0, 120);
        }
        if (body.bio !== undefined) {
          patch.bio = sanitizeCreatorBio(body.bio);
        }
        if (body.profileImageUrl !== undefined) {
          patch.profileImageUrl = sanitizeCreatorImageUrl(body.profileImageUrl);
        }
        if (body.overageCap != null) {
          patch.overageCap = Math.max(0, Math.round(Number(body.overageCap) || 0));
        }
        const share = parseSharePatch(body);
        if (share.shareBasis) patch.shareBasis = share.shareBasis;
        if (share.revenueShareCreatorPct != null) {
          patch.revenueShareCreatorPct = share.revenueShareCreatorPct;
        }
        if (share.revenueShareAasPct != null) {
          patch.revenueShareAasPct = share.revenueShareAasPct;
        }
        if (share.revenueShareCreatorPctAd !== undefined) {
          patch.revenueShareCreatorPctAd = share.revenueShareCreatorPctAd;
        }
        if (share.payoutMode) patch.payoutMode = share.payoutMode;
        if (share.flatPerItemCents != null) patch.flatPerItemCents = share.flatPerItemCents;
        if (body.betaStartAt !== undefined) {
          patch.betaStartAt = body.betaStartAt ? new Date(String(body.betaStartAt)) : null;
        }
        if (body.betaEndAt !== undefined) {
          patch.betaEndAt = body.betaEndAt ? new Date(String(body.betaEndAt)) : null;
        }
        if (body.emailAutomationToggles && typeof body.emailAutomationToggles === "object") {
          patch.emailAutomationToggles = body.emailAutomationToggles as Record<string, boolean>;
        }
        // Shop name / tagline / home background live in branding JSON.
        if (
          body.shopName !== undefined ||
          body.shopDescription !== undefined ||
          body.backgroundImageUrl !== undefined ||
          body.headingFont !== undefined
        ) {
          patch.branding = mergeCreatorBranding(
            creator.branding as Record<string, unknown> | null,
            {
              shopName: body.shopName,
              shopDescription: body.shopDescription,
              backgroundImageUrl: body.backgroundImageUrl,
              headingFont: body.headingFont,
            },
          );
        }

        // Starting active_beta without end date → default beta window.
        if (patch.status === "active_beta" && !creator.betaStartAt && patch.betaStartAt === undefined) {
          patch.betaStartAt = new Date();
        }
        if (
          patch.status === "active_beta" &&
          !creator.betaEndAt &&
          patch.betaEndAt === undefined &&
          body.betaEndAt === undefined
        ) {
          const end = new Date();
          end.setUTCDate(end.getUTCDate() + DEFAULT_CREATOR_BETA_DAYS);
          patch.betaEndAt = end;
        }

        const [updated] = await db
          .update(creators)
          .set(patch)
          .where(eq(creators.id, creator.id))
          .returning();

        invalidateCreatorHostCache(updated.username);
        await syncLinkedApplicationFromCreator(updated);
        res.json({ creator: sanitizeCreatorForAdmin(updated) });
      } catch (e: any) {
        console.error("[creators] patch creator failed:", e);
        res.status(500).json({ error: e?.message || "Failed to update creator" });
      }
    },
  );

  app.get(
    "/api/platform/creators/:id",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const [creator] = await db
        .select()
        .from(creators)
        .where(eq(creators.id, req.params.id))
        .limit(1);
      if (!creator) return res.status(404).json({ error: "Creator not found" });
      const assigned = await db
        .select()
        .from(creatorCustomizerPages)
        .where(eq(creatorCustomizerPages.creatorId, creator.id))
        .orderBy(asc(creatorCustomizerPages.sortOrder));
      const payoutSummary = await getCreatorPayoutSummary(creator.id);
      const notes = await db
        .select()
        .from(creatorNotes)
        .where(eq(creatorNotes.creatorId, creator.id))
        .orderBy(desc(creatorNotes.createdAt))
        .limit(50);
      const emails = await db
        .select()
        .from(creatorEmailLog)
        .where(eq(creatorEmailLog.creatorId, creator.id))
        .orderBy(desc(creatorEmailLog.createdAt))
        .limit(30);
      res.json({
        creator: sanitizeCreatorForAdmin(creator),
        assigned,
        payoutSummary,
        notes,
        emails,
      });
    },
  );

  /** Partner / beta lifecycle actions. */
  app.post(
    "/api/platform/creators/:id/actions",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const action = String(req.body?.action || "");
        if (!isCreatorBetaAction(action)) {
          return res.status(400).json({ error: "Invalid action." });
        }
        const [creator] = await db
          .select()
          .from(creators)
          .where(eq(creators.id, req.params.id))
          .limit(1);
        if (!creator) return res.status(404).json({ error: "Creator not found" });
        const updated = await applyCreatorBetaAction({
          creator,
          action,
          extendDays: req.body?.extendDays != null ? Number(req.body.extendDays) : undefined,
        });
        await syncLinkedApplicationFromCreator(updated);
        res.json({ creator: sanitizeCreatorForAdmin(updated) });
      } catch (e: any) {
        console.error("[creators] action failed:", e);
        res.status(500).json({ error: e?.message || "Action failed" });
      }
    },
  );

  app.get(
    "/api/platform/creators/:id/payouts",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const summary = await getCreatorPayoutSummary(req.params.id);
      const payouts = await listCreatorPayouts(req.params.id);
      res.json({ summary, payouts });
    },
  );

  app.post(
    "/api/platform/creators/:id/payouts",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const body = req.body ?? {};
        const amountCents =
          body.amountCents != null
            ? Math.round(Number(body.amountCents))
            : Math.round(Number(body.amountDollars || 0) * 100);
        const payout = await recordCreatorPayout({
          creatorId: req.params.id,
          amountCents,
          method: body.method ? String(body.method) : null,
          adminNote: body.adminNote ? String(body.adminNote) : null,
          markPaid: !!body.markPaid,
          status: body.status,
          periodStart: body.periodStart ? new Date(String(body.periodStart)) : null,
          periodEnd: body.periodEnd ? new Date(String(body.periodEnd)) : null,
        });
        const summary = await getCreatorPayoutSummary(req.params.id);
        res.status(201).json({ payout, summary });
      } catch (e: any) {
        console.error("[creators] record payout failed:", e);
        res.status(400).json({ error: e?.message || "Failed to record payout" });
      }
    },
  );

  app.patch(
    "/api/platform/creators/:id/payouts/:payoutId",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const status = String(req.body?.status || "");
        const payout = await updateCreatorPayoutStatus({
          payoutId: req.params.payoutId,
          creatorId: req.params.id,
          status: status as any,
        });
        if (!payout) return res.status(404).json({ error: "Payout not found" });
        const summary = await getCreatorPayoutSummary(req.params.id);
        res.json({ payout, summary });
      } catch (e: any) {
        res.status(400).json({ error: e?.message || "Failed to update payout" });
      }
    },
  );

  app.post(
    "/api/platform/creators/:id/notes",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const body = String(req.body?.body || "").trim();
      if (!body) return res.status(400).json({ error: "Note body is required." });
      const [note] = await db
        .insert(creatorNotes)
        .values({
          creatorId: req.params.id,
          author: req.shopDomain || "admin",
          body: body.slice(0, 5000),
        })
        .returning();
      res.status(201).json({ note });
    },
  );

  /** Admin: recent daily attribution rollups for a creator. */
  app.get(
    "/api/platform/creators/:id/stats",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const days = Math.min(90, Math.max(1, parseInt(String(req.query.days || "14"), 10) || 14));
      // Ensure today is fresh before reading.
      await rollupCreatorDailyStats({
        day: utcDayKey(),
        creatorId: req.params.id,
      }).catch(() => {});
      const rows = await db
        .select()
        .from(creatorDailyStats)
        .where(eq(creatorDailyStats.creatorId, req.params.id))
        .orderBy(desc(creatorDailyStats.day))
        .limit(days);
      res.json({ days: rows });
    },
  );

  /** Admin: recent creator order ledger rows (+ lines). */
  app.get(
    "/api/platform/creators/:id/orders",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "25"), 10) || 25));
      const since = parseOrderBound(req.query.since);
      const until = parseOrderBound(req.query.until);
      const orders = await db
        .select()
        .from(creatorOrders)
        .where(
          and(
            eq(creatorOrders.creatorId, req.params.id),
            since ? gte(creatorOrders.createdAt, since) : undefined,
            until ? lt(creatorOrders.createdAt, until) : undefined,
          ),
        )
        .orderBy(desc(creatorOrders.createdAt))
        .limit(limit);
      const orderIds = orders.map((o) => o.id);
      const lines =
        orderIds.length === 0
          ? []
          : await db
              .select()
              .from(creatorOrderLines)
              .where(inArray(creatorOrderLines.creatorOrderId, orderIds));
      const visibleLines = lines.filter(includeLineInDesignBreakdown);
      const designs = await designsForOrderLines(visibleLines).catch((err) => {
        console.warn("[platform creators] order designs:", (err as Error)?.message);
        return visibleLines.map((line) => ({
          designTitle: line.designTitle || null,
          mockupUrl: line.mockupUrl || null,
          myPetRenderId: line.myPetRenderId || null,
        }));
      });
      const linesByOrder = new Map<string, Array<(typeof visibleLines)[number] & { designTitle: string | null; mockupUrl: string | null }>>();
      visibleLines.forEach((line, index) => {
        const design = designs[index];
        const list = linesByOrder.get(line.creatorOrderId) || [];
        list.push({
          ...line,
          designTitle: design?.designTitle || line.designTitle || null,
          mockupUrl: design?.mockupUrl || line.mockupUrl || null,
        });
        linesByOrder.set(line.creatorOrderId, list);
      });
      res.json({
        orders: orders.map((o) => ({
          ...o,
          lines: linesByOrder.get(o.id) || [],
        })),
      });
    },
  );

  app.get(
    "/api/platform/style-catalog",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const {
          getNormalizedPlatformShop,
          getPlatformMerchantId,
          listAssignableCatalog,
        } = await import("../creator-styles");
        const fallbackMerchantIds = await sessionMerchantIds(req);
        const styles = await listAssignableCatalog({
          fallbackMerchantId: fallbackMerchantIds[0] ?? null,
          fallbackMerchantIds,
        });
        res.json({
          shop:
            getNormalizedPlatformShop() ||
            normalizeMyshopifyShopDomain(String(req.shopDomain || "")) ||
            null,
          merchantId: (await getPlatformMerchantId()) || fallbackMerchantIds[0] || null,
          styles: styles.map((s) => ({
            id: s.id,
            name: s.name,
            category: s.category,
            creatorScope: (s as any).creatorScope || "merchant",
            isActive: s.isActive,
            sortOrder: s.sortOrder,
          })),
        });
      } catch (e: any) {
        console.error("[creators] style catalog failed:", e);
        res.status(500).json({ error: e?.message || "Failed to load style catalog" });
      }
    },
  );

  app.get(
    "/api/platform/creators/:id/styles",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const [creator] = await db
        .select({ id: creators.id })
        .from(creators)
        .where(eq(creators.id, req.params.id))
        .limit(1);
      if (!creator) return res.status(404).json({ error: "Creator not found" });
      const { listCreatorStyleAssignments } = await import("../creator-styles");
      const styles = await listCreatorStyleAssignments(creator.id);
      res.json({ styles });
    },
  );

  app.post(
    "/api/platform/creators/:id/styles/assign",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const ids = parseStylePresetIds(req.body?.stylePresetIds);
        if (ids.length === 0) {
          return res.status(400).json({ error: "stylePresetIds is required." });
        }
        const { assignStylesToCreator } = await import("../creator-styles");
        const fallbackMerchantIds = await sessionMerchantIds(req);
        const styles = await assignStylesToCreator({
          creatorId: req.params.id,
          stylePresetIds: ids,
          fallbackMerchantId: fallbackMerchantIds[0] ?? null,
          fallbackMerchantIds,
        });
        res.json({ styles });
      } catch (e: any) {
        console.error("[creators] assign styles failed:", e);
        res.status(400).json({ error: e?.message || "Failed to assign styles" });
      }
    },
  );

  app.post(
    "/api/platform/creators/:id/styles/retire",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const ids = parseStylePresetIds(req.body?.stylePresetIds);
        if (ids.length === 0) {
          return res.status(400).json({ error: "stylePresetIds is required." });
        }
        const { retireCreatorStyles } = await import("../creator-styles");
        const styles = await retireCreatorStyles({
          creatorId: req.params.id,
          stylePresetIds: ids,
        });
        res.json({ styles });
      } catch (e: any) {
        console.error("[creators] retire styles failed:", e);
        res.status(400).json({ error: e?.message || "Failed to retire styles" });
      }
    },
  );

  app.post(
    "/api/platform/creators/:id/styles/duplicate",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const sourceStylePresetId = Number(req.body?.sourceStylePresetId);
        if (!Number.isInteger(sourceStylePresetId) || sourceStylePresetId <= 0) {
          return res.status(400).json({ error: "sourceStylePresetId is required." });
        }
        const { duplicateStyleAndAssignExclusive } = await import("../creator-styles");
        const style = await duplicateStyleAndAssignExclusive({
          sourceStylePresetId,
          creatorId: req.params.id,
          name: req.body?.name ? String(req.body.name) : undefined,
        });
        res.status(201).json({ style });
      } catch (e: any) {
        console.error("[creators] duplicate style failed:", e);
        res.status(400).json({ error: e?.message || "Failed to duplicate style" });
      }
    },
  );

  app.post(
    "/api/platform/creators/:id/styles/reorder",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      try {
        const ids = parseStylePresetIds(req.body?.stylePresetIds);
        if (ids.length === 0) {
          return res.status(400).json({ error: "stylePresetIds is required." });
        }
        const { reorderCreatorStyles } = await import("../creator-styles");
        const styles = await reorderCreatorStyles({
          creatorId: req.params.id,
          stylePresetIds: ids,
        });
        res.json({ styles });
      } catch (e: any) {
        console.error("[creators] reorder styles failed:", e);
        res.status(400).json({ error: e?.message || "Failed to reorder styles" });
      }
    },
  );

  app.get(
    "/api/platform/styles/:id",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid style id" });
      const { getPlatformStyleById } = await import("../creator-styles");
      const style = await getPlatformStyleById(id);
      if (!style) return res.status(404).json({ error: "Style not found" });
      res.json(style);
    },
  );

  app.patch(
    "/api/platform/styles/:id",
    isAuthenticated,
    async (req: any, res: Response) => {
      if (!requirePlatformAdmin(req, res)) return;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid style id" });
      try {
        const { updatePlatformStyle } = await import("../creator-styles");
        const {
          name,
          promptPrefix,
          promptPrefixDark,
          category,
          baseImageUrl,
          baseImageUrls,
          promptPlaceholder,
          descriptionOptional,
          options,
          generationModel,
          generationQuality,
          vectorizeEnabled,
          userSlotSchema,
          backgroundSelectorEnabled,
          defaultBackgroundColor,
          backgroundRequired,
        } = req.body || {};
        const { persistGenerationModel, persistGenerationQuality, persistVectorizeEnabled } = await import("@shared/styleGeneration");
        const { persistUserSlotSchema } = await import("@shared/promptLayers");
        const {
          persistBackgroundRequired,
          persistBackgroundSelectorEnabled,
          persistDefaultBackgroundColor,
        } = await import("@shared/styleBackgroundConfig");
        const style = await updatePlatformStyle(id, {
          ...(name !== undefined ? { name } : {}),
          ...(promptPrefix !== undefined ? { promptPrefix } : {}),
          ...(promptPrefixDark !== undefined ? { promptPrefixDark: promptPrefixDark || null } : {}),
          ...(category !== undefined ? { category } : {}),
          ...(baseImageUrl !== undefined ? { baseImageUrl: baseImageUrl || null } : {}),
          ...(promptPlaceholder !== undefined ? { promptPlaceholder: promptPlaceholder || null } : {}),
          ...(descriptionOptional !== undefined ? { descriptionOptional: !!descriptionOptional } : {}),
          ...(options !== undefined ? { options: options || null } : {}),
          ...(baseImageUrls !== undefined ? { baseImageUrls: baseImageUrls || null } : {}),
          ...(generationModel !== undefined
            ? { generationModel: persistGenerationModel(generationModel) ?? null }
            : {}),
          ...(generationQuality !== undefined
            ? { generationQuality: persistGenerationQuality(generationQuality) ?? null }
            : {}),
          ...(vectorizeEnabled !== undefined
            ? { vectorizeEnabled: persistVectorizeEnabled(vectorizeEnabled) ?? null }
            : {}),
          ...(userSlotSchema !== undefined
            ? { userSlotSchema: persistUserSlotSchema(userSlotSchema) ?? null }
            : {}),
          ...(backgroundSelectorEnabled !== undefined
            ? {
                backgroundSelectorEnabled:
                  persistBackgroundSelectorEnabled(backgroundSelectorEnabled) ?? null,
              }
            : {}),
          ...(defaultBackgroundColor !== undefined
            ? {
                defaultBackgroundColor:
                  persistDefaultBackgroundColor(defaultBackgroundColor) ?? null,
              }
            : {}),
          ...(backgroundRequired !== undefined
            ? { backgroundRequired: persistBackgroundRequired(backgroundRequired) ?? null }
            : {}),
        } as any);
        const bgFanOut =
          backgroundSelectorEnabled !== undefined ||
          defaultBackgroundColor !== undefined ||
          backgroundRequired !== undefined;
        const { resolveCatalogSlug } = await import("@shared/styleCatalog");
        const catalogSlug = resolveCatalogSlug(style);
        if (bgFanOut && catalogSlug) {
          await storage.updateStyleBackgroundByCatalogSlug(catalogSlug, {
            ...(backgroundSelectorEnabled !== undefined
              ? {
                  backgroundSelectorEnabled:
                    persistBackgroundSelectorEnabled(backgroundSelectorEnabled) ?? null,
                }
              : {}),
            ...(defaultBackgroundColor !== undefined
              ? {
                  defaultBackgroundColor:
                    persistDefaultBackgroundColor(defaultBackgroundColor) ?? null,
                }
              : {}),
            ...(backgroundRequired !== undefined
              ? { backgroundRequired: persistBackgroundRequired(backgroundRequired) ?? null }
              : {}),
          });
        }
        res.json(style);
      } catch (e: any) {
        console.error("[creators] update platform style failed:", e);
        res.status(400).json({ error: e?.message || "Failed to update style" });
      }
    },
  );
}

function primaryMockupUrl(raw: unknown): string | null {
  try {
    const imgs = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!imgs || typeof imgs !== "object") return null;
    const row = imgs as Record<string, unknown>;
    const gallery = Array.isArray(row.gallery) ? row.gallery : [];
    const primary = row.primary || row.front || gallery[0];
    return typeof primary === "string" && primary.trim() ? primary.trim() : null;
  } catch {
    return null;
  }
}

function parseStylePresetIds(raw: unknown): number[] {
  const arr = Array.isArray(raw) ? raw : [];
  return [...new Set(arr.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))];
}

async function sessionMerchantIds(req: any): Promise<string[]> {
  const ids: string[] = [];
  const add = (id?: string | null) => {
    const v = String(id || "").trim();
    if (v && !ids.includes(v)) ids.push(v);
  };
  const sessionShop = normalizeMyshopifyShopDomain(String(req.shopDomain || ""));
  if (sessionShop) {
    const byShop = await storage.getMerchantByShop(sessionShop);
    add(byShop?.id);
    add(byShop?.userId);
  }
  if (req.user?.claims?.sub) {
    const byUser = await storage.getMerchantByUserId(String(req.user.claims.sub));
    add(byUser?.id);
    add(byUser?.userId);
  }
  return ids;
}
