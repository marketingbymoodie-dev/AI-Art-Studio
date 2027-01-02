import { randomBytes } from "crypto";
import { readFileSync } from "fs";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decryptAppSecret, encryptAppSecret } from "./credential-crypto";
import {
  buildMyPetGeneratedCustomData,
  hashMetaEmail,
  isMyPetGeneratedEventId,
  myPetGeneratedValueUsd,
  metaCapiErrorMessage,
  normalizeFacebookPixelId,
  normalizeMetaTestEventCode,
  shopStorefrontEventUrl,
} from "./my-pet-meta-capi";
import { decideShopCapiSkip } from "./my-pet-meta-pixel";

describe("MyPetGenerated CAPI helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("accepts a UUID event id and rejects other strings", () => {
    expect(isMyPetGeneratedEventId("9ada1bcf-0657-4a3f-9443-86a4988f0c1e")).toBe(true);
    expect(isMyPetGeneratedEventId("not-an-id")).toBe(false);
  });

  it("hashes a normalised email and never keeps the raw address", () => {
    const hashed = hashMetaEmail("  Shopper@Example.COM ");
    expect(hashed).toBe(hashMetaEmail("shopper@example.com"));
    expect(hashed).toMatch(/^[a-f0-9]{64}$/);
    expect(hashed).not.toContain("shopper");
  });

  it("prices the My Pet shirt as base plus surcharge in dollars", () => {
    expect(myPetGeneratedValueUsd(3495, 100)).toBe(35.95);
    const custom = buildMyPetGeneratedCustomData({
      title: "Bruh Softstyle Tee",
      shopifyProductId: "gid://shopify/Product/12345",
      variantCents: 3495,
      surchargeCents: 100,
    });
    expect(custom).toEqual({
      content_name: "Bruh Softstyle Tee",
      content_ids: ["12345"],
      content_type: "product",
      value: 35.95,
      currency: "USD",
    });
  });

  it("accepts a numeric pixel id only", () => {
    expect(normalizeFacebookPixelId("1234567890")).toBe("1234567890");
    expect(normalizeFacebookPixelId("fb-pixel")).toBe("");
  });

  it("wires the pixel fire after the mockup paint, not on generate success", () => {
    const js = readFileSync(path.join(process.cwd(), "extensions/theme-extension/assets/appai-my-pet.js"), "utf8");
    const apply = js.slice(js.indexOf("function applyGenerated"), js.indexOf("function showGenerationError"));
    expect(apply).toContain("armMyPetGeneratedEvent(genRes)");
    expect(apply).not.toContain("fbq(");
    expect(js).toContain("heroPaintedSaved(generatedHeroUrl())");
    expect(js).toContain("trackCustom', 'MyPetGenerated'");
    expect(js).toContain("my-pet/generated-event");
    const liquid = readFileSync(path.join(process.cwd(), "extensions/theme-extension/blocks/my-pet.liquid"), "utf8");
    expect(liquid).toContain("data-product-title=");
  });

  it("round-trips a CAPI token through APP_ENCRYPTION_KEY and never stores plaintext", () => {
    const env = { APP_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
    const token = "EAABsbCS1iHgBAKtestTokenValue9876";
    const stored = encryptAppSecret(token, env);
    expect(stored.startsWith("v1:")).toBe(true);
    expect(stored).not.toContain(token);
    expect(decryptAppSecret(stored, env)).toBe(token);
  });

  it("skips CAPI when the shop is unconfigured, disabled, or missing credentials", () => {
    expect(decideShopCapiSkip({ enabled: false, pixelId: "", accessToken: "", configured: false })).toBe("shop_capi_missing_config");
    expect(decideShopCapiSkip({ enabled: false, pixelId: "1234567890", accessToken: "token", configured: true })).toBe("shop_capi_disabled");
    expect(decideShopCapiSkip({ enabled: true, pixelId: "1234567890", accessToken: "", configured: true })).toBe("shop_capi_missing_config");
    expect(decideShopCapiSkip({ enabled: true, pixelId: "1234567890", accessToken: "token", configured: true })).toBeNull();
  });

  it("posts CAPI to the shop pixel id when config is complete", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ events_received: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { postMyPetGeneratedCapiEvent } = await import("./my-pet-meta-capi");
    const pixelId = "1234567890";
    const token = "shop-token-value";
    const posted = await postMyPetGeneratedCapiEvent({
      pixelId,
      accessToken: token,
      eventId: "9ada1bcf-0657-4a3f-9443-86a4988f0c1e",
      eventSourceUrl: "https://petstage.myshopify.com/",
      userData: { client_user_agent: "test" },
      customData: { content_name: "Bruh Softstyle Tee", content_ids: ["1"], content_type: "product", value: 35.95, currency: "USD" },
    });
    expect(posted.ok).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/v21.0/${pixelId}/events`);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(encodeURIComponent(token));
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body || "{}"));
    expect(payload.data[0].action_source).toBe("website");
    expect(payload.data[0].event_source_url).toBe("https://petstage.myshopify.com/");
    expect(payload.data[0].event_name).toBe("MyPetGenerated");
    expect(payload.data[0].event_id).toBe("9ada1bcf-0657-4a3f-9443-86a4988f0c1e");
    expect(payload).not.toHaveProperty("test_event_code");
    expect(decideShopCapiSkip({ enabled: true, pixelId, accessToken: token, configured: true })).toBeNull();
  });

  it("adds test_event_code only when a test send provides one", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      events_received: 1,
      messages: [],
      fbtrace_id: "trace-test",
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { postMyPetGeneratedCapiEvent } = await import("./my-pet-meta-capi");
    const posted = await postMyPetGeneratedCapiEvent({
      pixelId: "1234567890",
      accessToken: "shop-token-value",
      eventId: "9ada1bcf-0657-4a3f-9443-86a4988f0c1e",
      eventSourceUrl: "https://petstage.myshopify.com/",
      userData: { client_user_agent: "test" },
      customData: { content_name: "MyPetGenerated test", content_ids: ["1"], content_type: "product", value: 1, currency: "USD" },
      testEventCode: "TEST12345",
    });
    expect(posted.ok).toBe(true);
    expect(posted.eventsReceived).toBe(1);
    expect(posted.messages).toEqual([]);
    expect(posted.fbtraceId).toBe("trace-test");
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body || "{}"));
    expect(payload.test_event_code).toBe("TEST12345");
    expect(payload.data[0].event_name).toBe("MyPetGenerated");
  });

  it("returns Meta's error message, code, and fbtrace_id", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      error: {
        message: "Invalid OAuth access token",
        code: 190,
        fbtrace_id: "trace-error",
      },
    }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const { postMyPetGeneratedCapiEvent } = await import("./my-pet-meta-capi");
    const posted = await postMyPetGeneratedCapiEvent({
      pixelId: "1234567890",
      accessToken: "shop-token-value",
      eventId: "9ada1bcf-0657-4a3f-9443-86a4988f0c1e",
      eventSourceUrl: "https://petstage.myshopify.com/",
      userData: { client_user_agent: "test" },
      customData: { content_name: "MyPetGenerated test", content_ids: ["1"], content_type: "product", value: 1, currency: "USD" },
    });
    expect(posted.ok).toBe(false);
    expect(posted.error).toBe("Invalid OAuth access token");
    expect(posted.errorCode).toBe(190);
    expect(posted.fbtraceId).toBe("trace-error");
  });

  it("accepts a Meta test event code and rejects other strings", () => {
    expect(normalizeMetaTestEventCode("  TEST12345  ")).toBe("TEST12345");
    expect(normalizeMetaTestEventCode("")).toBe("");
    expect(() => normalizeMetaTestEventCode("TEST 12345")).toThrow(/Test events tab/);
  });

  it("builds a shop storefront URL and surfaces Meta's Invalid parameter detail", () => {
    expect(shopStorefrontEventUrl("petstage.myshopify.com")).toBe("https://petstage.myshopify.com/");
    expect(metaCapiErrorMessage({
      message: "Invalid parameter",
      error_user_msg: "The event_source_url parameter is required for website events.",
    })).toBe("Invalid parameter: The event_source_url parameter is required for website events.");
  });

  it("sends the admin test event as a website event with a storefront URL", () => {
    const src = readFileSync(path.join(process.cwd(), "server/my-pet-meta-capi.ts"), "utf8");
    const realFn = src.slice(
      src.indexOf("export async function sendMyPetGeneratedCapi"),
      src.indexOf("export function metaCapiErrorMessage"),
    );
    const testFn = src.slice(src.indexOf("export async function sendMyPetGeneratedTestEvent"));
    expect(realFn).not.toContain("testEventCode");
    expect(realFn).not.toContain("test_event_code");
    expect(testFn).toContain("eventSourceUrl");
    expect(testFn).toContain("shopStorefrontEventUrl");
    expect(testFn).toContain("client_user_agent");
    expect(testFn).toContain("testEventCode");
  });

  it("does not read the retired global Facebook env vars", () => {
    const src = readFileSync(path.join(process.cwd(), "server/my-pet-meta-capi.ts"), "utf8");
    expect(src).not.toContain("FACEBOOK_CAPI_ACCESS_TOKEN");
    expect(src).not.toContain("FACEBOOK_PIXEL_ID");
    expect(src).toContain("loadShopMetaPixelCapi");
  });
});
