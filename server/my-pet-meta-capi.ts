/**
 * Server-side mirror of the storefront MyPetGenerated pixel event.
 * Client and server share event_id so Meta can dedup. Missing token or
 * pixel id skips the POST; generation itself is never blocked.
 */
import { createHash } from "crypto";

export const MY_PET_GENERATED_EVENT = "MyPetGenerated";
const EVENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PIXEL_ID_RE = /^\d{5,20}$/;

export type MyPetGeneratedCustomData = {
  content_name: string;
  content_ids: string[];
  content_type: "product";
  value: number;
  currency: "USD";
};

export function isMyPetGeneratedEventId(value: unknown): boolean {
  return EVENT_ID_RE.test(String(value || "").trim());
}

export function normalizeFacebookPixelId(value: unknown): string {
  const id = String(value || "").trim();
  return PIXEL_ID_RE.test(id) ? id : "";
}

export function hashMetaEmail(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export function myPetGeneratedValueUsd(variantCents: number, surchargeCents: number): number {
  const base = Number.isFinite(variantCents) ? Math.max(0, Math.round(variantCents)) : 0;
  const fee = Number.isFinite(surchargeCents) ? Math.max(0, Math.round(surchargeCents)) : 0;
  return Math.round(base + fee) / 100;
}

export function buildMyPetGeneratedCustomData(args: {
  title: string;
  shopifyProductId: string;
  variantCents: number;
  surchargeCents: number;
}): MyPetGeneratedCustomData {
  return {
    content_name: String(args.title || "").trim() || "My Pet design",
    content_ids: [String(args.shopifyProductId || "").replace(/\D/g, "")].filter(Boolean),
    content_type: "product",
    value: myPetGeneratedValueUsd(args.variantCents, args.surchargeCents),
    currency: "USD",
  };
}

async function lookupCustomerEmail(shop: string, token: string, customerId: string): Promise<string> {
  const id = String(customerId || "").replace(/\D/g, "");
  if (!id) return "";
  try {
    const res = await fetch(`https://${shop}/admin/api/2025-10/customers/${id}.json?fields=email`, {
      headers: { "X-Shopify-Access-Token": token },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return "";
    const body = (await res.json()) as { customer?: { email?: string | null } };
    return String(body.customer?.email || "").trim();
  } catch {
    return "";
  }
}

async function shopAccessToken(shop: string): Promise<string> {
  const { storage } = await import("./storage");
  const { ensureValidOfflineAccessToken } = await import("./shopify-offline-token");
  const installation = await storage.getShopifyInstallationByShop(shop);
  if (!installation?.accessToken) return "";
  const tokenReady = await ensureValidOfflineAccessToken(installation);
  return tokenReady.ok ? tokenReady.accessToken : installation.accessToken;
}

export async function sendMyPetGeneratedCapi(args: {
  shop: string;
  deviceKey: string;
  renderId: string;
  shopifyProductId: string;
  variantId: string;
  eventId: string;
  eventSourceUrl: string;
  clientIp: string;
  clientUserAgent: string;
  loggedInCustomerId: string;
  pixelIdHint?: string;
}): Promise<{ ok: true; skipped?: string; customData?: MyPetGeneratedCustomData }> {
  if (!isMyPetGeneratedEventId(args.eventId)) {
    throw new Error("event_id is required");
  }
  const renderId = String(args.renderId || "").trim();
  const shopifyProductId = String(args.shopifyProductId || "").replace(/\D/g, "");
  if (!renderId || !shopifyProductId) throw new Error("renderId and shopifyProductId are required");

  const { and, eq } = await import("drizzle-orm");
  const { db } = await import("./db");
  const { designProducts, myPetRenders } = await import("@shared/schema");
  const { getMyPetSettings } = await import("./my-pet");
  const { readVariantShopCents } = await import("./my-pet-shop-prices");

  const [render] = await db
    .select({
      id: myPetRenders.id,
      shopifyProductId: myPetRenders.shopifyProductId,
    })
    .from(myPetRenders)
    .where(and(
      eq(myPetRenders.id, renderId),
      eq(myPetRenders.shopDomain, args.shop),
      eq(myPetRenders.deviceKey, args.deviceKey),
    ))
    .limit(1);
  if (!render || String(render.shopifyProductId) !== shopifyProductId) {
    throw new Error("Design not found");
  }

  const [product] = await db
    .select({ title: designProducts.title })
    .from(designProducts)
    .where(and(eq(designProducts.shop, args.shop), eq(designProducts.shopifyProductId, shopifyProductId)))
    .limit(1);

  const token = await shopAccessToken(args.shop);
  let variantCents = 0;
  if (token) {
    const prices = await readVariantShopCents(args.shop, shopifyProductId, token);
    const variantId = String(args.variantId || "").replace(/\D/g, "");
    variantCents = (variantId && prices[variantId]) || Object.values(prices)[0] || 0;
  }
  const settings = await getMyPetSettings(args.shop);
  const customData = buildMyPetGeneratedCustomData({
    title: product?.title || "",
    shopifyProductId,
    variantCents,
    surchargeCents: settings.surchargeCents,
  });

  const accessToken = String(process.env.FACEBOOK_CAPI_ACCESS_TOKEN || "").trim();
  if (!accessToken) {
    console.warn("[my-pet] MyPetGenerated CAPI skipped: FACEBOOK_CAPI_ACCESS_TOKEN is not set");
    return { ok: true, skipped: "missing_token", customData };
  }
  const pixelId = normalizeFacebookPixelId(process.env.FACEBOOK_PIXEL_ID) || normalizeFacebookPixelId(args.pixelIdHint);
  if (!pixelId) {
    console.warn("[my-pet] MyPetGenerated CAPI skipped: Facebook pixel id is not available");
    return { ok: true, skipped: "missing_pixel", customData };
  }

  const userData: Record<string, unknown> = {};
  if (args.clientUserAgent) userData.client_user_agent = args.clientUserAgent.slice(0, 512);
  if (args.clientIp && args.clientIp !== "unknown") userData.client_ip_address = args.clientIp;
  if (token && args.loggedInCustomerId) {
    const email = await lookupCustomerEmail(args.shop, token, args.loggedInCustomerId);
    if (email) userData.em = [hashMetaEmail(email)];
  }

  try {
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${pixelId}/events?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: [{
            event_name: MY_PET_GENERATED_EVENT,
            event_time: Math.floor(Date.now() / 1000),
            event_id: args.eventId,
            action_source: "website",
            event_source_url: String(args.eventSourceUrl || "").slice(0, 1024) || undefined,
            user_data: userData,
            custom_data: customData,
          }],
        }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn(`[my-pet] MyPetGenerated CAPI HTTP ${res.status}: ${text.slice(0, 240)}`);
    }
  } catch (err) {
    console.warn("[my-pet] MyPetGenerated CAPI failed:", (err as Error)?.message || err);
  }
  return { ok: true, customData };
}
