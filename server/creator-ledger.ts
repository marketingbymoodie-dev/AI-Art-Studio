/**
 * Creator Marketplace Phase 5 — financial ledger.
 * Accrues AI gen costs, records order P&L from orders/paid, adjusts refunds.
 */
import { and, eq, gte, inArray, like, lt, sql } from "drizzle-orm";
import {
  computeCreatorOrderPnl,
  computeTransactionFeeCents,
  CREATOR_SHARE_BASES,
  DEFAULT_FLAT_PER_ITEM_CENTS,
  isMyPetGenerationFeeLine,
  parseCreatorPayoutMode,
  type RefundedLineQty,
  type CreatorPayoutMode,
  type CreatorShareBasis,
} from "@shared/creatorMarketplace";
import { isPetposterousAffiliateShop } from "./creator-affiliate";
import {
  catalogVariantCosts,
  creatorGenerationCosts,
  creatorOrderLines,
  creatorOrders,
  creators,
  generationJobs,
  publishedProducts,
} from "@shared/schema";
import { resolveVariantFromMap } from "@shared/variantMapResolve";
import { db } from "./db";
import {
  aiCostUsdToCents,
  getAiGenerationCostUsd,
  getCreatorPlatformShopDomain,
  getCreatorTransactionFeeConfig,
  isCreatorMarketplaceEnabled,
} from "./creator-config";
import {
  designFieldsForRecordedLine,
  httpsUrlOrNull,
  lineOwnsDesignMockup,
} from "./creator-order-design";
import { ensureValidOfflineAccessToken } from "./shopify-offline-token";
import { normalizeShopifyOrderLine } from "./flat-order-fulfillment";
import { storage } from "./storage";
import {
  affiliateCreatorFromSignals,
  affiliateRefStillOpen,
  channelForAffiliateCredit,
  creatorChannelFromNoteAttributes,
  creatorForAffiliateLine,
  creatorRefAtFromNoteAttributes,
  creatorSharePctForChannel,
  creatorUsernameFromNoteAttributes,
  discountCodesFromOrder,
  isPetposterousAffiliateShop,
  type AffiliateChannel,
} from "./creator-affiliate";
import { lookupCreatorByDiscountCode } from "./creator-discounts";
import { lookupCreatorByUsername } from "./creator-host";
function dollarsToCents(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.round(n * 100));
}

function normalizeShop(shop: string | null | undefined): string {
  return String(shop || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");
}

function isPlatformShop(shop: string): boolean {
  const platform = normalizeShop(getCreatorPlatformShopDomain());
  if (!platform) return false;
  const s = normalizeShop(shop);
  return s === platform || s === platform.replace(/\.myshopify\.com$/, "");
}

function parseShareBasis(raw: string | null | undefined): CreatorShareBasis {
  const v = String(raw || "").trim();
  return (CREATOR_SHARE_BASES as readonly string[]).includes(v)
    ? (v as CreatorShareBasis)
    : "net_contribution";
}

function shopifyOrderIdKey(order: any): string {
  if (order?.admin_graphql_api_id) return String(order.admin_graphql_api_id);
  if (order?.id != null) return String(order.id);
  return "";
}

/** Accrue AI cost snapshot for a completed creator generation (idempotent per job). */
export async function recordCreatorGenerationCost(params: {
  creatorId: string;
  generationJobId: string;
  sessionId?: string | null;
  customerId?: string | null;
  customizerPageId?: string | null;
  billingMode?: string | null;
}): Promise<{ inserted: boolean; costCents: number }> {
  if (!isCreatorMarketplaceEnabled()) {
    return { inserted: false, costCents: 0 };
  }
  const costUsd = await getAiGenerationCostUsd();
  const costCents = aiCostUsdToCents(costUsd);
  try {
    await db.insert(creatorGenerationCosts).values({
      creatorId: params.creatorId,
      generationJobId: params.generationJobId,
      sessionId: params.sessionId || null,
      customerId: params.customerId || null,
      customizerPageId: params.customizerPageId || null,
      costCents,
      billingMode: params.billingMode || null,
    });
    return { inserted: true, costCents };
  } catch (e: any) {
    // Unique on generation_job_id — already accrued.
    if (String(e?.message || e).includes("unique") || e?.code === "23505") {
      return { inserted: false, costCents };
    }
    throw e;
  }
}

async function lookupUnitCogsCents(params: {
  productTypeId: number | null;
  sizeId: string | null;
  colorId: string | null;
}): Promise<{ unitCogsCents: number; shippingCents: number }> {
  if (!params.productTypeId || params.productTypeId <= 0) {
    return { unitCogsCents: 0, shippingCents: 0 };
  }
  try {
    const pt = await storage.getProductType(params.productTypeId);
    if (!pt) return { unitCogsCents: 0, shippingCents: 0 };

    let printifyVariantId: string | null = null;
    try {
      const map = JSON.parse(pt.variantMap || "{}");
      const resolved = resolveVariantFromMap(map, params.sizeId, params.colorId || "default");
      if (resolved?.entry?.printifyVariantId != null) {
        printifyVariantId = String(resolved.entry.printifyVariantId);
      }
    } catch {
      /* ignore */
    }

    if (printifyVariantId) {
      const [row] = await db
        .select({
          baseCogsCents: catalogVariantCosts.baseCogsCents,
          shipping: catalogVariantCosts.shippingFirstItemUsCents,
        })
        .from(catalogVariantCosts)
        .where(
          and(
            eq(catalogVariantCosts.productTypeId, params.productTypeId),
            eq(catalogVariantCosts.supplier, "printify"),
            eq(catalogVariantCosts.supplierVariantId, printifyVariantId),
            eq(catalogVariantCosts.isRemoved, false),
          ),
        )
        .limit(1);
      if (row?.baseCogsCents != null && row.baseCogsCents > 0) {
        return {
          unitCogsCents: row.baseCogsCents,
          shippingCents: Math.max(0, row.shipping ?? 0),
        };
      }
    }

    // Fallback: product_types.printify_costs JSON (dollars keyed by size or size:color).
    try {
      const costs = JSON.parse(pt.printifyCosts || "{}") as Record<string, number>;
      const size = String(params.sizeId || "").toLowerCase();
      const color = String(params.colorId || "default").toLowerCase();
      const candidates = [
        `${size}:${color}`,
        size,
        params.sizeId || "",
        `${params.sizeId}:${params.colorId || "default"}`,
      ];
      for (const key of candidates) {
        if (key && costs[key] != null && Number(costs[key]) > 0) {
          return {
            unitCogsCents: Math.round(Number(costs[key]) * 100),
            shippingCents: 0,
          };
        }
      }
      const first = Object.values(costs).find((v) => Number(v) > 0);
      if (first != null) {
        return { unitCogsCents: Math.round(Number(first) * 100), shippingCents: 0 };
      }
    } catch {
      /* ignore */
    }
  } catch (e: any) {
    console.warn("[creator-ledger] COGS lookup failed:", e?.message || e);
  }
  return { unitCogsCents: 0, shippingCents: 0 };
}

async function resolveJobIdFromLine(
  shop: string,
  props: Record<string, string>,
  variantId: string | null,
): Promise<string | null> {
  const fromProp = String(props._appai_job_id || "").trim().split("::")[0];
  if (fromProp && !fromProp.includes(" · ")) return fromProp;

  if (variantId) {
    const numeric = String(variantId).replace("gid://shopify/ProductVariant/", "");
    try {
      const [pp] = await db
        .select({ designId: publishedProducts.designId })
        .from(publishedProducts)
        .where(
          and(
            eq(publishedProducts.shop, normalizeShop(shop)),
            eq(publishedProducts.shopifyVariantId, numeric),
          ),
        )
        .limit(1);
      if (pp?.designId) {
        const jobId = String(pp.designId).split("::")[0];
        if (jobId && !jobId.includes(" · ")) {
          const job = await storage.getGenerationJob(jobId).catch(() => null);
          if (job) return job.id;
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

async function resolveCreatorIdForLine(params: {
  props: Record<string, string>;
  jobId: string | null;
}): Promise<{ creatorId: string; sessionId: string | null } | null> {
  const fromProp = params.props._creator_id?.trim();
  if (fromProp) {
    const [row] = await db
      .select({ id: creators.id })
      .from(creators)
      .where(eq(creators.id, fromProp))
      .limit(1);
    if (row) {
      return {
        creatorId: row.id,
        sessionId: params.props._creator_session || null,
      };
    }
  }

  const username = params.props._creator_username?.trim().toLowerCase();
  if (username) {
    const [row] = await db
      .select({ id: creators.id })
      .from(creators)
      .where(eq(creators.username, username))
      .limit(1);
    if (row) {
      return {
        creatorId: row.id,
        sessionId: params.props._creator_session || null,
      };
    }
  }

  if (params.jobId) {
    try {
      const [job] = await db
        .select({
          creatorId: generationJobs.creatorId,
          creatorSessionId: generationJobs.creatorSessionId,
        })
        .from(generationJobs)
        .where(eq(generationJobs.id, params.jobId))
        .limit(1);
      if (job?.creatorId) {
        return {
          creatorId: job.creatorId,
          sessionId: job.creatorSessionId || params.props._creator_session || null,
        };
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

type LineDraft = {
  shopifyLineId: string | null;
  productTypeId: number | null;
  generationJobId: string | null;
  quantity: number;
  unitRevenueCents: number;
  unitCogsCents: number;
  lineDiscountCents: number;
  shippingCogsCents: number;
  sessionId: string | null;
  designTitle: string | null;
  mockupUrl: string | null;
  myPetRenderId: string | null;
  payoutEligible: boolean;
};

async function fetchShopifyVariantImage(shop: string, variantId: string): Promise<string | null> {
  try {
    const domain = normalizeShop(shop);
    if (!domain) return null;
    const installation = await storage.getShopifyInstallationByShop(domain);
    if (!installation) return null;
    const token = await ensureValidOfflineAccessToken(installation);
    if (!token.ok) return null;
    const res = await fetch(`https://${domain}/admin/api/2025-10/graphql.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": token.accessToken,
      },
      body: JSON.stringify({
        query:
          "query($id: ID!) { productVariant(id: $id) { image { url } product { featuredImage { url } } } }",
        variables: { id: `gid://shopify/ProductVariant/${variantId}` },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const body = await res.json().catch(() => ({}));
    const variant = body?.data?.productVariant;
    return (
      httpsUrlOrNull(variant?.image?.url) ||
      httpsUrlOrNull(variant?.product?.featuredImage?.url)
    );
  } catch (err) {
    console.warn("[creator-ledger] variant image:", (err as Error)?.message);
    return null;
  }
}

function shopifyVariantImageUrl(
  shop: string,
  variantId: string | null,
  cache: Map<string, Promise<string | null>>,
): Promise<string | null> {
  const numeric = String(variantId || "").replace(/\D/g, "");
  if (!numeric) return Promise.resolve(null);
  const hit = cache.get(numeric);
  if (hit) return hit;
  const pending = fetchShopifyVariantImage(shop, numeric);
  cache.set(numeric, pending);
  return pending;
}

/**
 * Record creator order P&L from a paid Shopify order (idempotent per creator+order).
 * Only lines with creator attribution are included; typically platform-shop checkouts.
 */
export async function recordCreatorOrdersFromPaidWebhook(
  shop: string,
  order: any,
): Promise<{ creatorsTouched: number; ordersUpserted: number }> {
  if (!isCreatorMarketplaceEnabled()) {
    return { creatorsTouched: 0, ordersUpserted: 0 };
  }
  // Creator checkouts use the platform shop. Petposterous referral orders are
  // the one other shop: the creator is on the order, not on each line.
  const affiliateShop = isPetposterousAffiliateShop(shop);
  if (!isPlatformShop(shop) && !affiliateShop) {
    return { creatorsTouched: 0, ordersUpserted: 0 };
  }

  const orderKey = shopifyOrderIdKey(order);
  if (!orderKey || !Array.isArray(order?.line_items)) {
    return { creatorsTouched: 0, ordersUpserted: 0 };
  }

  let orderCreator: { creatorId: string; sessionId: string | null } | null = null;
  let affiliateRef: string | null = null;
  let affiliateSource: "code" | "link" | null = null;
  let affiliateChannel: AffiliateChannel = "organic";
  if (affiliateShop) {
    const noteOpen = affiliateRefStillOpen(creatorRefAtFromNoteAttributes(order));
    const noteUsername = noteOpen ? creatorUsernameFromNoteAttributes(order) : null;
    const noteCreator = noteUsername ? await lookupCreatorByUsername(noteUsername) : null;
    const codeCreator = await lookupCreatorByDiscountCode(discountCodesFromOrder(order));
    const picked = affiliateCreatorFromSignals(
      codeCreator ? { creatorId: codeCreator.id, username: codeCreator.username } : null,
      noteCreator ? { creatorId: noteCreator.id, username: noteCreator.username } : null,
    );
    if (picked) {
      orderCreator = { creatorId: picked.creator.creatorId, sessionId: null };
      affiliateRef = picked.creator.username;
      affiliateSource = picked.source;
      affiliateChannel = channelForAffiliateCredit({
        source: picked.source,
        noteChannel: noteOpen ? creatorChannelFromNoteAttributes(order) : "organic",
        noteUsername,
        creditedUsername: picked.creator.username,
      });
    }
  }

  const feeCfg = await getCreatorTransactionFeeConfig();
  const variantImages = new Map<string, Promise<string | null>>();
  const byCreator = new Map<
    string,
    { lines: LineDraft[]; sessionId: string | null }
  >();

  for (const raw of order.line_items) {
    const line = normalizeShopifyOrderLine(raw);
    const props = line.properties;
    // Phase 8 packs are wallet top-ups, not product P&L.
    if (
      props._credit_pack_id ||
      String(raw.sku || "").startsWith("appai-pack-") ||
      String(raw.sku || "").startsWith("studio-pack-")
    ) {
      continue;
    }
    const qty = Math.max(1, Number(raw.quantity) || 1);
    const linePriceCents = dollarsToCents(raw.price);
    const lineDiscountCents = Array.isArray(raw.discount_allocations)
      ? raw.discount_allocations.reduce(
          (s: number, d: any) => s + dollarsToCents(d.amount),
          0,
        )
      : 0;

    const jobId = await resolveJobIdFromLine(shop, props, line.variantId);
    const lineCreator = await resolveCreatorIdForLine({ props, jobId });
    const creator = creatorForAffiliateLine(lineCreator, affiliateShop ? orderCreator : null);
    if (!creator) continue;

    let productTypeId: number | null = null;
    let sizeId = props.Size || props.size || null;
    let colorId = props.Color || props.color || props.frameColor || "default";
    if (jobId) {
      try {
        const job = await storage.getGenerationJob(jobId);
        if (job?.productTypeId) productTypeId = Number(job.productTypeId) || null;
        if (!sizeId && job?.size) sizeId = String(job.size);
        if ((!colorId || colorId === "default") && (job as any)?.frameColor) {
          colorId = String((job as any).frameColor);
        }
      } catch {
        /* ignore */
      }
    }

    const cogs = await lookupUnitCogsCents({
      productTypeId,
      sizeId,
      colorId,
    });

    const ownsDesign = lineOwnsDesignMockup(props);
    const design = designFieldsForRecordedLine({
      props,
      title: raw.title,
      name: raw.name,
      variantTitle: raw.variant_title,
      variantImageUrl: ownsDesign
        ? null
        : await shopifyVariantImageUrl(shop, line.variantId, variantImages),
    });
    const payoutEligible = !isMyPetGenerationFeeLine({
      quantity: qty,
      sku: raw.sku,
      title: raw.title,
      name: raw.name,
      properties: props,
    });
    const draft: LineDraft = {
      shopifyLineId: raw.id != null ? String(raw.id) : null,
      productTypeId,
      generationJobId: jobId,
      quantity: qty,
      unitRevenueCents: linePriceCents,
      unitCogsCents: cogs.unitCogsCents,
      lineDiscountCents,
      shippingCogsCents: cogs.shippingCents,
      sessionId: creator.sessionId,
      designTitle: design.designTitle,
      mockupUrl: design.mockupUrl,
      myPetRenderId: design.myPetRenderId,
      payoutEligible,
    };

    const bucket = byCreator.get(creator.creatorId) || {
      lines: [],
      sessionId: creator.sessionId,
    };
    bucket.lines.push(draft);
    if (!bucket.sessionId && creator.sessionId) bucket.sessionId = creator.sessionId;
    byCreator.set(creator.creatorId, bucket);
  }

  if (byCreator.size === 0) {
    return { creatorsTouched: 0, ordersUpserted: 0 };
  }

  let ordersUpserted = 0;
  for (const [creatorId, bucket] of byCreator) {
    const [creatorRow] = await db
      .select({
        shareBasis: creators.shareBasis,
        revenueShareCreatorPct: creators.revenueShareCreatorPct,
        revenueShareAasPct: creators.revenueShareAasPct,
        revenueShareCreatorPctAd: creators.revenueShareCreatorPctAd,
        payoutMode: creators.payoutMode,
        flatPerItemCents: creators.flatPerItemCents,
      })
      .from(creators)
      .where(eq(creators.id, creatorId))
      .limit(1);
    if (!creatorRow) continue;

    const grossCents = bucket.lines.reduce(
      (s, l) => s + l.unitRevenueCents * l.quantity,
      0,
    );
    const discountCents = bucket.lines.reduce((s, l) => s + l.lineDiscountCents, 0);
    const fulfilmentCostCents = bucket.lines.reduce(
      (s, l) => s + l.unitCogsCents * l.quantity + l.shippingCogsCents,
      0,
    );
    const chargeable = Math.max(0, grossCents - discountCents);
    const transactionFeeCents = computeTransactionFeeCents({
      amountCents: chargeable,
      feePct: feeCfg.feePct,
      feeFixedCents: feeCfg.feeFixedCents,
    });

    const jobIds = [
      ...new Set(
        bucket.lines
          .map((l) => l.generationJobId)
          .filter((id): id is string => !!id),
      ),
    ];
    let aiGenCostCents = 0;
    if (jobIds.length > 0) {
      const costRows = await db
        .select({
          costCents: creatorGenerationCosts.costCents,
          jobId: creatorGenerationCosts.generationJobId,
        })
        .from(creatorGenerationCosts)
        .where(
          and(
            eq(creatorGenerationCosts.creatorId, creatorId),
            inArray(creatorGenerationCosts.generationJobId, jobIds),
          ),
        );
      aiGenCostCents = costRows.reduce((s, r) => s + (r.costCents || 0), 0);
    }

    const [existing] = await db
      .select({
        id: creatorOrders.id,
        refundCents: creatorOrders.refundCents,
        refundedItemQty: creatorOrders.refundedItemQty,
        payoutMode: creatorOrders.payoutMode,
        flatPerItemCents: creatorOrders.flatPerItemCents,
      })
      .from(creatorOrders)
      .where(
        and(
          eq(creatorOrders.creatorId, creatorId),
          eq(creatorOrders.shopifyOrderId, orderKey),
        ),
      )
      .limit(1);

    const refundCents = existing?.refundCents ?? 0;
    const refundedItemQty = existing?.refundedItemQty ?? 0;
    const payoutMode: CreatorPayoutMode = parseCreatorPayoutMode(creatorRow.payoutMode);
    const flatPerItemCents = Math.max(
      0,
      Math.round(creatorRow.flatPerItemCents ?? DEFAULT_FLAT_PER_ITEM_CENTS),
    );
    const eligibleItemQty = bucket.lines.reduce(
      (sum, line) => sum + (line.payoutEligible ? line.quantity : 0),
      0,
    );
    const orderChannel: AffiliateChannel =
      orderCreator?.creatorId === creatorId ? affiliateChannel : "organic";
    const pnl = computeCreatorOrderPnl({
      grossCents,
      discountCents,
      fulfilmentCostCents,
      transactionFeeCents,
      aiGenCostCents,
      refundCents,
      shareBasis: parseShareBasis(creatorRow.shareBasis),
      revenueShareCreatorPct: creatorSharePctForChannel(
        orderChannel,
        creatorRow.revenueShareCreatorPct,
        creatorRow.revenueShareCreatorPctAd,
      ),
      revenueShareAasPct: creatorRow.revenueShareAasPct,
      payoutMode,
      flatPerItemCents,
      eligibleItemQty,
      refundedItemQty,
    });

    const shippingCollectedCents = dollarsToCents(
      order.total_shipping_price_set?.shop_money?.amount ??
        order.shipping_lines?.[0]?.price ??
        0,
    );

    const attributionSnapshot = {
      shop: normalizeShop(shop),
      orderName: order.name || null,
      lineCount: bucket.lines.length,
      jobIds,
      recordedAt: new Date().toISOString(),
      ...(affiliateShop && orderCreator?.creatorId === creatorId && affiliateRef
        ? { affiliateRef, affiliateSource, channel: orderChannel }
        : { channel: orderChannel }),
    };

    const keptRefundedQty = new Map<string, number>();
    let orderId = existing?.id;
    if (existing) {
      const priorLines = await db
        .select({
          shopifyLineId: creatorOrderLines.shopifyLineId,
          refundedQty: creatorOrderLines.refundedQty,
        })
        .from(creatorOrderLines)
        .where(eq(creatorOrderLines.creatorOrderId, existing.id));
      for (const prior of priorLines) {
        if (prior.shopifyLineId && prior.refundedQty > 0) {
          keptRefundedQty.set(prior.shopifyLineId, prior.refundedQty);
        }
      }
      await db
        .update(creatorOrders)
        .set({
          shopifyOrderName: order.name || null,
          sessionId: bucket.sessionId,
          attributionSnapshot,
          channel: orderChannel,
          grossCents,
          discountCents,
          shippingCollectedCents,
          fulfilmentCostCents,
          transactionFeeCents,
          productProfitCents: pnl.productProfitCents,
          aiGenCostCents,
          netContributionCents: pnl.netContributionCents,
          creatorShareCents: pnl.creatorShareCents,
          aasShareCents: pnl.aasShareCents,
          payoutMode,
          flatPerItemCents,
          eligibleItemQty,
          status: refundCents > 0 ? "partially_refunded" : "paid",
          updatedAt: new Date(),
        })
        .where(eq(creatorOrders.id, existing.id));
      await db
        .delete(creatorOrderLines)
        .where(eq(creatorOrderLines.creatorOrderId, existing.id));
    } else {
      const [inserted] = await db
        .insert(creatorOrders)
        .values({
          creatorId,
          shopifyOrderId: orderKey,
          shopifyOrderName: order.name || null,
          sessionId: bucket.sessionId,
          attributionSnapshot,
          channel: orderChannel,
          grossCents,
          discountCents,
          shippingCollectedCents,
          fulfilmentCostCents,
          transactionFeeCents,
          productProfitCents: pnl.productProfitCents,
          aiGenCostCents,
          netContributionCents: pnl.netContributionCents,
          creatorShareCents: pnl.creatorShareCents,
          aasShareCents: pnl.aasShareCents,
          refundCents: 0,
          payoutMode,
          flatPerItemCents,
          eligibleItemQty,
          refundedItemQty: 0,
          status: "paid",
        })
        .returning({ id: creatorOrders.id });
      orderId = inserted.id;
    }

    if (orderId) {
      await db.insert(creatorOrderLines).values(
        bucket.lines.map((l) => ({
          creatorOrderId: orderId!,
          shopifyLineId: l.shopifyLineId,
          productTypeId: l.productTypeId,
          generationJobId: l.generationJobId,
          quantity: l.quantity,
          unitRevenueCents: l.unitRevenueCents,
          unitCogsCents: l.unitCogsCents,
          designTitle: l.designTitle,
          mockupUrl: l.mockupUrl,
          myPetRenderId: l.myPetRenderId,
          payoutEligible: l.payoutEligible,
          refundedQty: l.shopifyLineId
            ? Math.min(l.quantity, keptRefundedQty.get(l.shopifyLineId) || 0)
            : 0,
        })),
      );
      ordersUpserted++;
      try {
        const { relaxTrafficFloor } = await import("./creator-traffic-floor-alert");
        await relaxTrafficFloor(creatorId);
      } catch (err) {
        console.warn("[creator-ledger] traffic floor relax failed:", (err as Error)?.message);
      }
    }
  }

  return { creatorsTouched: byCreator.size, ordersUpserted };
}

async function findCreatorOrdersByShopifyId(orderId: string) {
  const orderKeys = [
    String(orderId),
    orderId.startsWith("gid://")
      ? orderId
      : `gid://shopify/Order/${String(orderId).replace(/\D/g, "")}`,
    String(orderId).replace(/\D/g, ""),
  ].filter(Boolean);

  const rows = await db
    .select()
    .from(creatorOrders)
    .where(inArray(creatorOrders.shopifyOrderId, orderKeys));

  if (rows.length > 0) return rows;

  const digits = String(orderId).replace(/\D/g, "");
  if (!digits) return [];
  // Narrow scan fallback for mismatched gid vs numeric ids.
  const all = await db
    .select()
    .from(creatorOrders)
    .where(like(creatorOrders.shopifyOrderId, `%${digits}%`))
    .limit(20);
  return all.filter(
    (r) =>
      r.shopifyOrderId.includes(digits) ||
      String(r.shopifyOrderId).replace(/\D/g, "") === digits,
  );
}

/**
 * Platform shops keep the existing money clawback. Petposterous referral shops
 * only claw back flat-per-item orders, by refunded garment quantity.
 */
async function creatorOrdersForRefund(shop: string, orderId: string) {
  if (!isCreatorMarketplaceEnabled()) return [];
  const platform = isPlatformShop(shop);
  const affiliate = isPetposterousAffiliateShop(shop);
  if (!platform && !affiliate) return [];
  const rows = await findCreatorOrdersByShopifyId(orderId);
  if (platform) return rows;
  return rows.filter((row) => parseCreatorPayoutMode(row.payoutMode) === "flat_per_item");
}

/** Apply absolute refund total to an existing creator order (idempotent max). */
export async function applyCreatorOrderRefund(params: {
  shop: string;
  orderId: string;
  refundCents: number;
  additionalRefundedQty?: number;
}): Promise<{ updated: number }> {
  const rows = await creatorOrdersForRefund(params.shop, params.orderId);
  if (rows.length === 0) return { updated: 0 };
  return applyRefundToRows(rows, params.refundCents, params.additionalRefundedQty || 0);
}

/** Add a refund event amount onto existing refund_cents. */
async function addRefundedQtyToLines(
  creatorOrderId: string,
  items: RefundedLineQty[],
): Promise<void> {
  if (items.length === 0) return;
  const lines = await db
    .select({
      id: creatorOrderLines.id,
      shopifyLineId: creatorOrderLines.shopifyLineId,
      quantity: creatorOrderLines.quantity,
      refundedQty: creatorOrderLines.refundedQty,
    })
    .from(creatorOrderLines)
    .where(eq(creatorOrderLines.creatorOrderId, creatorOrderId));
  for (const item of items) {
    const line = lines.find((row) => row.shopifyLineId === item.shopifyLineId);
    if (!line) continue;
    const next = Math.min(line.quantity, Math.max(0, line.refundedQty || 0) + item.quantity);
    if (next === line.refundedQty) continue;
    await db
      .update(creatorOrderLines)
      .set({ refundedQty: next })
      .where(eq(creatorOrderLines.id, line.id));
    line.refundedQty = next;
  }
}

export async function addCreatorOrderRefund(params: {
  shop: string;
  orderId: string;
  additionalRefundCents: number;
  additionalRefundedQty?: number;
  refundedLines?: RefundedLineQty[];
}): Promise<{ updated: number }> {
  const rows = await creatorOrdersForRefund(params.shop, params.orderId);
  if (rows.length === 0) return { updated: 0 };
  let updated = 0;
  for (const row of rows) {
    const r = await applyRefundToRows(
      [row],
      row.refundCents + Math.max(0, Math.round(params.additionalRefundCents || 0)),
      params.additionalRefundedQty || 0,
    );
    if (r.updated > 0) {
      await addRefundedQtyToLines(row.id, params.refundedLines || []);
    }
    updated += r.updated;
  }
  return { updated };
}

async function applyRefundToRows(
  rows: Array<typeof creatorOrders.$inferSelect>,
  refundCentsIn: number,
  additionalRefundedQty = 0,
): Promise<{ updated: number }> {
  // Treat inbound amount as absolute total refunded on the order (Shopify refunds
  // webhooks often send the refund event amount; callers pass cumulative when known).
  const inbound = Math.max(0, Math.round(refundCentsIn || 0));
  const addedQty = Math.max(0, Math.round(additionalRefundedQty || 0));
  let updated = 0;
  for (const row of rows) {
    const [creatorRow] = await db
      .select({
        shareBasis: creators.shareBasis,
        revenueShareCreatorPct: creators.revenueShareCreatorPct,
        revenueShareAasPct: creators.revenueShareAasPct,
      })
      .from(creators)
      .where(eq(creators.id, row.creatorId))
      .limit(1);
    if (!creatorRow) continue;

    const nextRefund = Math.min(
      row.grossCents,
      Math.max(row.refundCents, inbound),
    );
    const payoutMode = parseCreatorPayoutMode(row.payoutMode);
    const nextRefundedQty = Math.min(
      Math.max(0, row.eligibleItemQty || 0),
      Math.max(0, row.refundedItemQty || 0) + addedQty,
    );

    const pnl = computeCreatorOrderPnl({
      grossCents: row.grossCents,
      discountCents: row.discountCents,
      fulfilmentCostCents: row.fulfilmentCostCents,
      transactionFeeCents: row.transactionFeeCents,
      aiGenCostCents: row.aiGenCostCents,
      refundCents: nextRefund,
      shareBasis: parseShareBasis(creatorRow.shareBasis),
      revenueShareCreatorPct: creatorRow.revenueShareCreatorPct,
      revenueShareAasPct: creatorRow.revenueShareAasPct,
      payoutMode,
      flatPerItemCents: row.flatPerItemCents,
      eligibleItemQty: row.eligibleItemQty,
      refundedItemQty: nextRefundedQty,
    });

    const chargeable = Math.max(0, row.grossCents - row.discountCents);
    const fullyRefunded =
      payoutMode === "flat_per_item" && row.eligibleItemQty > 0
        ? nextRefundedQty >= row.eligibleItemQty
        : nextRefund >= chargeable;
    await db
      .update(creatorOrders)
      .set({
        refundCents: nextRefund,
        refundedItemQty: nextRefundedQty,
        productProfitCents: pnl.productProfitCents,
        netContributionCents: pnl.netContributionCents,
        creatorShareCents: pnl.creatorShareCents,
        aasShareCents: pnl.aasShareCents,
        status: fullyRefunded ? "refunded" : "partially_refunded",
        updatedAt: new Date(),
      })
      .where(eq(creatorOrders.id, row.id));
    updated++;
  }
  return { updated };
}

/** Mark creator orders cancelled (full refund of remaining product profit impact). */
export async function applyCreatorOrderCancelled(params: {
  shop: string;
  orderId: string;
}): Promise<{ updated: number }> {
  const matched = await creatorOrdersForRefund(params.shop, params.orderId);
  if (matched.length === 0) return { updated: 0 };

  let updated = 0;
  for (const row of matched) {
    const refundTarget = Math.max(0, row.grossCents - row.discountCents);
    const r = await applyRefundToRows(
      [row],
      refundTarget,
      Math.max(0, (row.eligibleItemQty || 0) - (row.refundedItemQty || 0)),
    );
    if (r.updated > 0) {
      await db
        .update(creatorOrders)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(eq(creatorOrders.id, row.id));
      const lines = await db
        .select({
          id: creatorOrderLines.id,
          quantity: creatorOrderLines.quantity,
          payoutEligible: creatorOrderLines.payoutEligible,
        })
        .from(creatorOrderLines)
        .where(eq(creatorOrderLines.creatorOrderId, row.id));
      for (const line of lines) {
        if (!line.payoutEligible) continue;
        await db
          .update(creatorOrderLines)
          .set({ refundedQty: line.quantity })
          .where(eq(creatorOrderLines.id, line.id));
      }
      updated += r.updated;
    }
  }
  return { updated };
}

/** Sum money fields for daily rollup (gen costs + orders). */
export async function sumCreatorMoneyForDay(params: {
  day: string;
  creatorId?: string;
}): Promise<
  Map<
    string,
    {
      genCostCents: number;
      orders: number;
      grossCents: number;
      productProfitCents: number;
      netContributionCents: number;
    }
  >
> {
  const start = new Date(`${params.day}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const out = new Map<
    string,
    {
      genCostCents: number;
      orders: number;
      grossCents: number;
      productProfitCents: number;
      netContributionCents: number;
    }
  >();

  const costWhere = params.creatorId
    ? and(
        gte(creatorGenerationCosts.createdAt, start),
        lt(creatorGenerationCosts.createdAt, end),
        eq(creatorGenerationCosts.creatorId, params.creatorId),
      )
    : and(
        gte(creatorGenerationCosts.createdAt, start),
        lt(creatorGenerationCosts.createdAt, end),
      );

  const costRows = await db
    .select({
      creatorId: creatorGenerationCosts.creatorId,
      genCostCents: sql<number>`coalesce(sum(${creatorGenerationCosts.costCents}), 0)::int`,
    })
    .from(creatorGenerationCosts)
    .where(costWhere)
    .groupBy(creatorGenerationCosts.creatorId);

  for (const row of costRows) {
    out.set(row.creatorId, {
      genCostCents: Number(row.genCostCents) || 0,
      orders: 0,
      grossCents: 0,
      productProfitCents: 0,
      netContributionCents: 0,
    });
  }

  const orderWhere = params.creatorId
    ? and(
        gte(creatorOrders.createdAt, start),
        lt(creatorOrders.createdAt, end),
        eq(creatorOrders.creatorId, params.creatorId),
      )
    : and(gte(creatorOrders.createdAt, start), lt(creatorOrders.createdAt, end));

  const orderRows = await db
    .select({
      creatorId: creatorOrders.creatorId,
      orders: sql<number>`count(*)::int`,
      grossCents: sql<number>`coalesce(sum(${creatorOrders.grossCents}), 0)::int`,
      productProfitCents: sql<number>`coalesce(sum(${creatorOrders.productProfitCents}), 0)::int`,
    })
    .from(creatorOrders)
    .where(orderWhere)
    .groupBy(creatorOrders.creatorId);

  for (const row of orderRows) {
    const cur = out.get(row.creatorId) || {
      genCostCents: 0,
      orders: 0,
      grossCents: 0,
      productProfitCents: 0,
      netContributionCents: 0,
    };
    cur.orders = Number(row.orders) || 0;
    cur.grossCents = Number(row.grossCents) || 0;
    cur.productProfitCents = Number(row.productProfitCents) || 0;
    // Period formula: Product Profit − AI gen costs (not sum of per-order net,
    // which only allocates AI to orders that linked a job).
    cur.netContributionCents = cur.productProfitCents - cur.genCostCents;
    out.set(row.creatorId, cur);
  }

  // Creators with gen costs but no orders still need net = 0 - genCost.
  for (const [id, cur] of out) {
    if (cur.orders === 0) {
      cur.netContributionCents = cur.productProfitCents - cur.genCostCents;
      out.set(id, cur);
    }
  }

  return out;
}
