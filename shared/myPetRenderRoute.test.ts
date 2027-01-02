import { describe, expect, it } from "vitest";
import {
  MY_PET_NB2_APPAREL_REASON,
  MY_PET_PLATFORM_RENDER_ROUTE,
  assertMyPetRouteAllowed,
  capMyPetQualityForShop,
  isMyPetRenderRouteShop,
  modelsForMyPetProvider,
  resolveMyPetRenderRoute,
  sanitizeMyPetStyleRenderRoutes,
} from "./myPetRenderRoute";

describe("My Pet render route", () => {
  it("defaults to Replicate Sunburst", () => {
    const resolved = resolveMyPetRenderRoute({ shopDomain: "petstage.myshopify.com" });
    expect(resolved).toMatchObject({
      ...MY_PET_PLATFORM_RENDER_ROUTE,
      modelSlug: "openai/gpt-image-2.5-sunburst",
      choiceLevel: "platform",
    });
  });

  it("uses listing, then style, then shop, then platform", () => {
    const shop = "petstage.myshopify.com";
    expect(resolveMyPetRenderRoute({
      shopDomain: shop,
      listingProvider: "openai",
      listingModel: "sunburst",
      artStyle: "woodcut",
      shopRoute: { provider: "replicate", model: "nano-banana-2" },
      styleRoutes: { woodcut: { provider: "replicate", model: "sunburst" } },
    }).choiceLevel).toBe("listing");

    expect(resolveMyPetRenderRoute({
      shopDomain: shop,
      artStyle: "woodcut",
      shopRoute: { provider: "openai", model: "sunburst" },
      styleRoutes: { woodcut: { provider: "replicate", model: "sunburst" } },
    })).toMatchObject({ provider: "replicate", model: "sunburst", choiceLevel: "style" });

    expect(resolveMyPetRenderRoute({
      shopDomain: shop,
      artStyle: "pen-ink",
      shopRoute: { provider: "openai", model: "sunburst" },
      styleRoutes: { woodcut: { provider: "replicate", model: "sunburst" } },
    })).toMatchObject({ provider: "openai", model: "sunburst", choiceLevel: "shop" });
  });

  it("ignores stored routes for shops that cannot select them", () => {
    const resolved = resolveMyPetRenderRoute({
      shopDomain: "other-merchant.myshopify.com",
      listingProvider: "openai",
      listingModel: "sunburst",
      shopRoute: { provider: "openai", model: "sunburst" },
    });
    expect(resolved).toMatchObject({ provider: "replicate", model: "sunburst", choiceLevel: "platform" });
    expect(isMyPetRenderRouteShop("other-merchant.myshopify.com")).toBe(false);
    expect(isMyPetRenderRouteShop("h7epay-gh.myshopify.com")).toBe(true);
    expect(isMyPetRenderRouteShop("petstage.myshopify.com")).toBe(true);
    expect(isMyPetRenderRouteShop("ai-art-studio-staging.myshopify.com")).toBe(true);
  });

  it("blocks Nano Banana 2 on apparel and caps other merchants at medium", () => {
    expect(() => assertMyPetRouteAllowed({ provider: "replicate", model: "nano-banana-2" }, "apparel"))
      .toThrow(MY_PET_NB2_APPAREL_REASON);
    expect(() => assertMyPetRouteAllowed({ provider: "replicate", model: "nano-banana-2" }, "poster")).not.toThrow();
    expect(capMyPetQualityForShop("other-merchant.myshopify.com", "high")).toBe("medium");
    expect(capMyPetQualityForShop("petstage.myshopify.com", "high")).toBe("high");
    expect(modelsForMyPetProvider("openai")).toEqual(["sunburst"]);
    expect(modelsForMyPetProvider("replicate")).toEqual(["sunburst", "nano-banana-2", "ideogram"]);
    expect(sanitizeMyPetStyleRenderRoutes({ woodcut: { provider: "openai", model: "sunburst" }, junk: { provider: "openai", model: "nano-banana-2" } }))
      .toEqual({ woodcut: { provider: "openai", model: "sunburst" } });
  });

  it("accepts Ideogram as a listing or shop choice and never as the platform default", () => {
    expect(MY_PET_PLATFORM_RENDER_ROUTE).toEqual({ provider: "replicate", model: "sunburst" });
    expect(resolveMyPetRenderRoute({
      shopDomain: "petstage.myshopify.com",
      listingProvider: "replicate",
      listingModel: "ideogram",
    })).toMatchObject({
      provider: "replicate",
      model: "ideogram",
      modelSlug: "ideogram-ai/ideogram-4-6",
      choiceLevel: "listing",
      transparentCapable: true,
    });
    expect(() => assertMyPetRouteAllowed({ provider: "replicate", model: "ideogram" }, "apparel")).not.toThrow();
    expect(sanitizeMyPetStyleRenderRoutes({
      "vintage-engraving": { provider: "replicate", model: "ideogram" },
    })).toEqual({ "vintage-engraving": { provider: "replicate", model: "ideogram" } });
  });
});
