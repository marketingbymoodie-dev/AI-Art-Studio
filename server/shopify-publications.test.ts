import { describe, expect, it } from "vitest";
import {
  catalogueFacebookBackfillCandidate,
  catalogueSalesChannels,
  creatorMerchandiseMissingMessage,
  isCheckoutPublication,
  isFacebookInstagramPublication,
  isMerchandiseMissingError,
  isOnlineStorePublication,
  isPosPublication,
  publishCatalogueFacebookInstagram,
  publishCatalogueProductToOnlineStore,
  shadowPublicationPlan,
  isStorefrontLiveStatus,
  partitionPublications,
  productIsOnOnlineStore,
  productIsStorefrontLive,
} from "./shopify-publications";

describe("publication classification", () => {
  it("keeps Online Store and custom-app / Headless channels for checkout", () => {
    expect(isCheckoutPublication("Online Store")).toBe(true);
    expect(isCheckoutPublication("Headless")).toBe(true);
    expect(isCheckoutPublication("Hydrogen")).toBe(true);
    expect(isCheckoutPublication("AI Art Studio (Staging)")).toBe(true);
    expect(isCheckoutPublication("Storefront API")).toBe(true);
  });

  it("identifies the Online Store publication by exact name", () => {
    expect(isOnlineStorePublication("Online Store")).toBe(true);
    expect(isOnlineStorePublication("online store")).toBe(true);
    expect(isOnlineStorePublication("AI Art Studio (Staging)")).toBe(false);
  });

  it("treats Point of Sale as POS-only", () => {
    expect(isPosPublication("Point of Sale")).toBe(true);
    expect(isCheckoutPublication("Point of Sale")).toBe(false);
    expect(isPosPublication("POS")).toBe(true);
  });

  it("partitions publications so custom apps are not unpublished", () => {
    const { checkout, pos } = partitionPublications([
      { id: "1", name: "Online Store" },
      { id: "2", name: "AI Art Studio (Staging)" },
      { id: "3", name: "Point of Sale" },
      { id: "4", name: "Headless" },
    ]);
    expect(checkout.map((c) => c.name)).toEqual([
      "Online Store",
      "AI Art Studio (Staging)",
      "Headless",
    ]);
    expect(pos.map((c) => c.name)).toEqual(["Point of Sale"]);
  });

  it("keeps a shadow on Online Store and drops POS, Shop, and other channels", () => {
    const plan = shadowPublicationPlan([
      { id: "1", name: "Online Store" },
      { id: "2", name: "Point of Sale" },
      { id: "3", name: "Shop" },
      { id: "4", name: "AI Art Studio (Staging)" },
    ]);
    expect(plan.onlineStore?.name).toBe("Online Store");
    expect(plan.others.map((channel) => channel.name)).toEqual([
      "Point of Sale",
      "Shop",
      "AI Art Studio (Staging)",
    ]);
  });
});

describe("productIsOnOnlineStore", () => {
  it("treats publishedOnPublication as already listed", () => {
    expect(
      productIsOnOnlineStore({
        publishedOnPublication: true,
        status: "UNLISTED",
      }),
    ).toBe(true);
  });

  it("falls back to resourcePublications named Online Store", () => {
    expect(
      productIsOnOnlineStore({
        publishedOnPublication: false,
        resourcePublications: {
          edges: [
            {
              node: {
                isPublished: true,
                publication: { name: "Online Store" },
              },
            },
          ],
        },
      }),
    ).toBe(true);
  });

  it("is false when Online Store is missing or unpublished", () => {
    expect(productIsOnOnlineStore(null)).toBe(false);
    expect(
      productIsOnOnlineStore({
        publishedOnPublication: false,
        resourcePublications: {
          edges: [
            {
              node: {
                isPublished: true,
                publication: { name: "Point of Sale" },
              },
            },
          ],
        },
      }),
    ).toBe(false);
  });
});

describe("productIsStorefrontLive", () => {
  it("rejects DRAFT even when already on Online Store", () => {
    expect(isStorefrontLiveStatus("DRAFT")).toBe(false);
    expect(
      productIsStorefrontLive({
        publishedOnPublication: true,
        status: "DRAFT",
        publishedAt: null,
      }),
    ).toBe(false);
  });

  it("accepts UNLISTED or ACTIVE with Online Store membership", () => {
    expect(isStorefrontLiveStatus("UNLISTED")).toBe(true);
    expect(
      productIsStorefrontLive({
        publishedOnPublication: true,
        status: "UNLISTED",
        publishedAt: "2026-09-14T00:00:00Z",
      }),
    ).toBe(true);
    expect(
      productIsStorefrontLive({
        publishedOnPublication: true,
        status: "ACTIVE",
      }),
    ).toBe(true);
  });
});

describe("catalogue sales channels", () => {
  const channels = [
    { id: "gid://shopify/Publication/1", name: "Online Store" },
    { id: "gid://shopify/Publication/2", name: "Shop" },
    { id: "gid://shopify/Publication/3", name: "Facebook & Instagram" },
    { id: "gid://shopify/Publication/4", name: "Point of Sale" },
  ];

  it("matches Facebook & Instagram with either spelling", () => {
    expect(isFacebookInstagramPublication("Facebook & Instagram")).toBe(true);
    expect(isFacebookInstagramPublication("facebook and instagram")).toBe(true);
    expect(isFacebookInstagramPublication("FACEBOOK & INSTAGRAM")).toBe(true);
    expect(isFacebookInstagramPublication("Shop")).toBe(false);
    expect(isFacebookInstagramPublication("Facebook Shop")).toBe(false);
  });

  it("selects only Online Store and Facebook & Instagram", () => {
    const plan = catalogueSalesChannels(channels);
    expect(plan.onlineStore?.id).toBe("gid://shopify/Publication/1");
    expect(plan.facebookInstagram?.name).toBe("Facebook & Instagram");
    expect(catalogueSalesChannels([{ id: "9", name: "Facebook and Instagram" }]).facebookInstagram?.id).toBe("9");
  });

  it("keeps active Petposterous products that are missing Facebook & Instagram", () => {
    expect(catalogueFacebookBackfillCandidate({
      vendor: "Petposterous",
      status: "ACTIVE",
      channels: ["Online Store", "Shop"],
    })).toBe(true);
    expect(catalogueFacebookBackfillCandidate({
      vendor: "Petposterous",
      status: "ACTIVE",
      channels: ["Online Store", "Facebook and Instagram"],
    })).toBe(false);
    expect(catalogueFacebookBackfillCandidate({
      vendor: "Petposterous",
      status: "DRAFT",
      channels: ["Online Store"],
    })).toBe(false);
    expect(catalogueFacebookBackfillCandidate({
      vendor: "Other",
      status: "ACTIVE",
      channels: ["Online Store"],
    })).toBe(false);
  });

  function mockShopify(publications: Array<{ id: string; name: string }>, publishErrorFor?: string) {
    const calls: Array<{ query: string; variables?: { input?: Array<{ publicationId: string }> } }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(String(init?.body || "{}"));
      calls.push(body);
      const query = String(body.query || "");
      if (query.includes("publications(first:")) {
        return new Response(JSON.stringify({
          data: { publications: { edges: publications.map((node) => ({ node })) } },
        }), { status: 200 });
      }
      if (query.includes("publishablePublish")) {
        const publicationId = body.variables?.input?.[0]?.publicationId;
        const message = publishErrorFor && publicationId === publishErrorFor ? "Channel rejected the product" : "";
        return new Response(JSON.stringify({
          data: { publishablePublish: { userErrors: message ? [{ message }] : [] } },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }) as typeof fetch;
    return {
      calls,
      restore() { globalThis.fetch = original; },
    };
  }

  it("publishes Online Store and Facebook & Instagram and unpublishes nothing", async () => {
    const shopify = mockShopify(channels);
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      await publishCatalogueProductToOnlineStore("demo.myshopify.com", "token", "55");
    } finally {
      console.warn = warn;
      shopify.restore();
    }
    const published = shopify.calls
      .filter((call) => call.query.includes("publishablePublish"))
      .map((call) => call.variables?.input?.[0]?.publicationId);
    expect(published).toEqual(["gid://shopify/Publication/1", "gid://shopify/Publication/3"]);
    expect(shopify.calls.some((call) => /unpublish/i.test(call.query))).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("warns and continues when Facebook & Instagram is missing", async () => {
    const shopify = mockShopify(channels.filter((channel) => channel.id !== "gid://shopify/Publication/3"));
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      await publishCatalogueProductToOnlineStore("demo.myshopify.com", "token", "55");
    } finally {
      console.warn = warn;
      shopify.restore();
    }
    const published = shopify.calls
      .filter((call) => call.query.includes("publishablePublish"))
      .map((call) => call.variables?.input?.[0]?.publicationId);
    expect(published).toEqual(["gid://shopify/Publication/1"]);
    expect(shopify.calls.some((call) => /unpublish/i.test(call.query))).toBe(false);
    expect(warnings.map((args) => args.join(" ")).join("\n")).toContain("missing on demo.myshopify.com for product 55");
  });

  it("warns and continues when Facebook & Instagram rejects the product", async () => {
    const shopify = mockShopify(channels, "gid://shopify/Publication/3");
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      await publishCatalogueProductToOnlineStore("demo.myshopify.com", "token", "55");
    } finally {
      console.warn = warn;
      shopify.restore();
    }
    expect(shopify.calls.some((call) => /unpublish/i.test(call.query))).toBe(false);
    expect(warnings.map((args) => args.join(" ")).join("\n")).toContain("publish failed on demo.myshopify.com for product 55");
  });

  it("still fails the listing when Online Store cannot be published", async () => {
    const shopify = mockShopify(channels, "gid://shopify/Publication/1");
    try {
      await expect(publishCatalogueProductToOnlineStore("demo.myshopify.com", "token", "55"))
        .rejects.toThrow(/Channel rejected the product/);
      expect(shopify.calls.some((call) => /unpublish/i.test(call.query))).toBe(false);
    } finally {
      shopify.restore();
    }
  });

  it("adds Facebook & Instagram without publishing another channel", async () => {
    const shopify = mockShopify(channels);
    try {
      await expect(publishCatalogueFacebookInstagram("demo.myshopify.com", "token", "55")).resolves.toBe("published");
    } finally {
      shopify.restore();
    }
    const published = shopify.calls
      .filter((call) => call.query.includes("publishablePublish"))
      .map((call) => call.variables?.input?.[0]?.publicationId);
    expect(published).toEqual(["gid://shopify/Publication/3"]);
    expect(shopify.calls.some((call) => /unpublish/i.test(call.query))).toBe(false);
  });
});

describe("merchandise missing errors", () => {
  it("detects Storefront cartCreate userErrors", () => {
    expect(
      isMerchandiseMissingError(
        "The merchandise with id gid://shopify/ProductVariant/46172438888682 does not exist.",
      ),
    ).toBe(true);
    expect(isMerchandiseMissingError("Variant is out of stock")).toBe(false);
    expect(creatorMerchandiseMissingMessage()).toMatch(/try Add to cart again/i);
  });
});
