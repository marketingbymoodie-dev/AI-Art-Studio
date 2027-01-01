import { readFileSync } from "fs";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildMyPetGeneratedCustomData,
  hashMetaEmail,
  isMyPetGeneratedEventId,
  myPetGeneratedValueUsd,
  normalizeFacebookPixelId,
} from "./my-pet-meta-capi";

describe("MyPetGenerated CAPI helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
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
});
