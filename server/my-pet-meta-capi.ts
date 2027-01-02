/**
 * Server-side mirror of the storefront MyPetGenerated pixel event.
 * Client and server share event_id so Meta can dedup. Missing token or
 * pixel id skips the POST; generation itself is never blocked.
 */
import { createHash, randomUUID } from "crypto";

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

export type MetaCapiPostResult = {
  ok: boolean;
  status: number;
  error?: string;
  errorCode?: number | string;
  eventsReceived?: number;
  messages?: unknown;
  fbtraceId?: string;
  eventTime: number;
};

export function normalizeMetaTestEventCode(value: unknown): string {
  const code = String(value || "").trim();
  if (!code) return "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(code)) {
    throw new Error("Test event code must be the code from Meta's Test events tab");
  }
  return code;
}

export async function postMyPetGeneratedCapiEvent(args: {
  pixelId: string;
  accessToken: string;
  eventId: string;
  eventSourceUrl?: string;
  userData: Record<string, unknown>;
  customData: MyPetGeneratedCustomData | Record<string, unknown>;
  testEventCode?: string;
}): Promise<MetaCapiPostResult> {
  const eventTime = Math.floor(Date.now() / 1000);
  const testEventCode = String(args.testEventCode || "").trim();
  try {
    const payload: Record<string, unknown> = {
      data: [{
        event_name: MY_PET_GENERATED_EVENT,
        event_time: eventTime,
        event_id: args.eventId,
        action_source: "website",
        event_source_url: String(args.eventSourceUrl || "").slice(0, 1024) || undefined,
        user_data: args.userData,
        custom_data: args.customData,
      }],
    };
    if (testEventCode) payload.test_event_code = testEventCode;
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${args.pixelId}/events?access_token=${encodeURIComponent(args.accessToken)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      },
    );
    const body = (await res.json().catch(() => ({}))) as {
      events_received?: number;
      messages?: unknown;
      fbtrace_id?: string;
      error?: { message?: string; error_user_msg?: string; code?: number | string; fbtrace_id?: string };
    };
    const fbtraceId = String(body.fbtrace_id || body.error?.fbtrace_id || "").trim() || undefined;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: metaCapiErrorMessage(body.error) || `Meta returned HTTP ${res.status}`,
        errorCode: body.error?.code,
        messages: body.messages,
        fbtraceId,
        eventTime,
      };
    }
    return {
      ok: true,
      status: res.status,
      eventsReceived: body.events_received,
      messages: body.messages,
      fbtraceId,
      eventTime,
    };
  } catch (err) {
    return { ok: false, status: 0, error: (err as Error)?.message || "Could not reach Meta", eventTime };
  }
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

  const { decideShopCapiSkip, loadShopMetaPixelCapi } = await import("./my-pet-meta-pixel");
  const shopCapi = await loadShopMetaPixelCapi(args.shop);
  const skip = decideShopCapiSkip(shopCapi);
  if (skip) {
    console.warn(`[my-pet] MyPetGenerated CAPI skipped: ${skip} shop=${args.shop}`);
    return { ok: true, skipped: skip, customData };
  }
  const accessToken = shopCapi.accessToken;
  const pixelId = shopCapi.pixelId;

  const userData: Record<string, unknown> = {};
  if (args.clientUserAgent) userData.client_user_agent = args.clientUserAgent.slice(0, 512);
  if (args.clientIp && args.clientIp !== "unknown") userData.client_ip_address = args.clientIp;
  if (token && args.loggedInCustomerId) {
    const email = await lookupCustomerEmail(args.shop, token, args.loggedInCustomerId);
    if (email) userData.em = [hashMetaEmail(email)];
  }

  const posted = await postMyPetGeneratedCapiEvent({
    pixelId,
    accessToken,
    eventId: args.eventId,
    eventSourceUrl: args.eventSourceUrl,
    userData,
    customData,
  });
  if (!posted.ok) {
    console.warn(`[my-pet] MyPetGenerated CAPI failed shop=${args.shop}: ${posted.error || posted.status}`);
  } else {
    console.log(`[my-pet] MyPetGenerated CAPI sent shop=${args.shop} pixel=${pixelId} event_id=${args.eventId}`);
  }
  return { ok: true, customData };
}

export function metaCapiErrorMessage(error?: { message?: string; error_user_msg?: string }): string {
  const detail = String(error?.error_user_msg || "").trim();
  const message = String(error?.message || "").trim();
  if (detail && message && detail !== message) return `${message}: ${detail}`;
  return detail || message;
}

export function shopStorefrontEventUrl(shop: string): string {
  const host = String(shop || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return host ? `https://${host}/` : "";
}

export async function sendMyPetGeneratedTestEvent(shop: string, reqInfo?: {
  eventSourceUrl?: string;
  clientIp?: string;
  clientUserAgent?: string;
  testEventCode?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  errorCode?: number | string;
  eventsReceived?: number;
  messages?: unknown;
  fbtraceId?: string;
  eventName: string;
  eventId?: string;
  eventTime?: number;
  sentAt?: string;
  pixelId?: string;
  testEventCodeSent: boolean;
}> {
  const { decideShopCapiSkip, loadShopMetaPixelCapi } = await import("./my-pet-meta-pixel");
  const shopCapi = await loadShopMetaPixelCapi(shop);
  const skip = decideShopCapiSkip(shopCapi);
  const testEventCode = normalizeMetaTestEventCode(reqInfo?.testEventCode);
  if (skip) {
    return { ok: false, error: skip, eventName: MY_PET_GENERATED_EVENT, testEventCodeSent: false };
  }
  const eventId = randomUUID();
  const eventSourceUrl = String(reqInfo?.eventSourceUrl || shopStorefrontEventUrl(shop)).slice(0, 1024);
  if (!eventSourceUrl) {
    return {
      ok: false,
      error: "Shop storefront URL is required for a website test event",
      eventName: MY_PET_GENERATED_EVENT,
      pixelId: shopCapi.pixelId,
      testEventCodeSent: false,
    };
  }
  const userData: Record<string, unknown> = {
    client_user_agent: String(reqInfo?.clientUserAgent || "AppAI-MyPet-Admin-Test").slice(0, 512),
  };
  const clientIp = String(reqInfo?.clientIp || "").trim();
  if (clientIp && clientIp !== "unknown") userData.client_ip_address = clientIp;
  const posted = await postMyPetGeneratedCapiEvent({
    pixelId: shopCapi.pixelId,
    accessToken: shopCapi.accessToken,
    eventId,
    eventSourceUrl,
    userData,
    customData: {
      content_name: "MyPetGenerated test",
      content_ids: ["1"],
      content_type: "product",
      value: 1,
      currency: "USD",
    },
    testEventCode: testEventCode || undefined,
  });
  const sentAt = new Date(posted.eventTime * 1000).toISOString();
  if (!posted.ok) {
    console.warn(`[my-pet] MyPetGenerated test CAPI failed shop=${shop}: ${posted.error || posted.status}`);
    return {
      ok: false,
      error: posted.error || "Test event failed",
      errorCode: posted.errorCode,
      messages: posted.messages,
      fbtraceId: posted.fbtraceId,
      eventName: MY_PET_GENERATED_EVENT,
      eventId,
      eventTime: posted.eventTime,
      sentAt,
      pixelId: shopCapi.pixelId,
      testEventCodeSent: !!testEventCode,
    };
  }
  console.log(`[my-pet] MyPetGenerated test CAPI sent shop=${shop} pixel=${shopCapi.pixelId} event_id=${eventId}`);
  return {
    ok: true,
    eventsReceived: posted.eventsReceived,
    messages: posted.messages,
    fbtraceId: posted.fbtraceId,
    eventName: MY_PET_GENERATED_EVENT,
    eventId,
    eventTime: posted.eventTime,
    sentAt,
    pixelId: shopCapi.pixelId,
    testEventCodeSent: !!testEventCode,
  };
}
