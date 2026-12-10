import { describe, expect, it } from "vitest";
import { PETPOSTEROUS_CATALOGUE_SHOP, PETSTAGE_CATALOGUE_SHOP, STAGING_CATALOGUE_SHOP } from "@shared/operatorCatalogue";
import {
  ADD_CHANNEL_MUTATION,
  REMOVE_CHANNEL_MUTATION,
  adminGraphql,
  assertDatabaseHost,
  assertLiveShopAllowed,
  parseFacebookChannelArgs,
  runFacebookChannelBackfill,
  targetShops,
  type ChannelProduct,
  type CliArgs,
  type FacebookChannelDeps,
  type PublicationNode,
  type UndoFile,
} from "./catalogue-facebook-channel";

const FACEBOOK_ID = "gid://shopify/Publication/facebook";
const ONLINE_ID = "gid://shopify/Publication/online";

function product(patch: Partial<ChannelProduct> = {}): ChannelProduct {
  return {
    id: "gid://shopify/Product/101",
    handle: "you-dont-own-me-t-shirt",
    title: "You Don't Own Me T-Shirt",
    productType: "Unisex Softstyle T-Shirt",
    vendor: "Petposterous",
    status: "ACTIVE",
    channels: ["Online Store"],
    ...patch,
  };
}

function args(patch: Partial<CliArgs> = {}): CliArgs {
  return {
    shop: PETSTAGE_CATALOGUE_SHOP,
    mode: "dry-run",
    confirmProduction: false,
    limit: null,
    only: null,
    undoFile: "tmp/facebook-channel-undo/test.json",
    batchPauseMs: 0,
    ...patch,
  };
}

function publications(includeFacebook = true): PublicationNode[] {
  const rows = [
    { id: ONLINE_ID, name: "Online Store" },
    { id: "gid://shopify/Publication/shop", name: "Shop" },
  ];
  if (includeFacebook) rows.push({ id: FACEBOOK_ID, name: "Facebook & Instagram" });
  return rows;
}

function harness(products: ChannelProduct[], includeFacebook = true) {
  const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
  const warnings: string[] = [];
  let undo: UndoFile = { shop: "", products: {} };
  const writes: UndoFile[] = [];
  const deps: FacebookChannelDeps = {
    loadProducts: async () => products,
    loadPublications: async () => publications(includeFacebook),
    graphql: async (query, variables) => {
      calls.push({ query, variables });
      if (query === ADD_CHANNEL_MUTATION) return { publishablePublish: { userErrors: [] } };
      if (query === REMOVE_CHANNEL_MUTATION) return { publishableUnpublish: { userErrors: [] } };
      throw new Error(`unexpected query ${query.slice(0, 40)}`);
    },
    readUndo: async () => undo,
    writeUndo: async (file) => {
      undo = file;
      writes.push(JSON.parse(JSON.stringify(file)) as UndoFile);
    },
    sleep: async () => undefined,
    log: () => undefined,
    warn: (line) => warnings.push(line),
  };
  return { deps, calls, warnings, writes, readUndo: () => undo };
}

const catalogue = [
  product(),
  product({
    id: "gid://shopify/Product/202",
    handle: "must-love-dogs-t-shirt",
    title: "Must Love Dogs T-Shirt",
    productType: "Unisex Softstyle T-Shirt",
  }),
  product({
    id: "gid://shopify/Product/303",
    handle: "must-love-dogs-comfort-colors",
    title: "Must Love Dogs Comfort Colors",
    productType: "Comfort Colors 1717",
  }),
  product({
    id: "gid://shopify/Product/404",
    handle: "already-both",
    title: "Already Both",
    channels: ["Online Store", "Facebook & Instagram", "Shop"],
  }),
];

describe("facebook channel backfill", () => {
  it("refuses the live shop and the production database without --confirm-production", () => {
    expect(() => parseFacebookChannelArgs(["--shop", PETPOSTEROUS_CATALOGUE_SHOP])).toThrow(/confirm-production/);
    expect(() => parseFacebookChannelArgs(["--shop", PETPOSTEROUS_CATALOGUE_SHOP, "--apply"])).toThrow(/confirm-production/);
    expect(() => assertLiveShopAllowed(PETPOSTEROUS_CATALOGUE_SHOP, false)).toThrow(/confirm-production/);
    expect(() => parseFacebookChannelArgs(["--shop", PETPOSTEROUS_CATALOGUE_SHOP, "--confirm-production"])).not.toThrow();
    expect(parseFacebookChannelArgs([]).shop).toBeNull();
    expect(targetShops(null)).toEqual([STAGING_CATALOGUE_SHOP, PETSTAGE_CATALOGUE_SHOP]);
    expect(targetShops(null)).not.toContain(PETPOSTEROUS_CATALOGUE_SHOP);

    const stagingUrl = "postgres://user:secret@altaria.proxy.rlwy.net:1234/railway";
    const oldProductionUrl = "postgres://user:secret@switchyard.proxy.rlwy.net:1234/railway";
    const productionUrl = "postgres://user:secret@hayabusa.proxy.rlwy.net:1234/railway";
    const otherUrl = "postgres://user:secret@example.com:1234/railway";
    expect(assertDatabaseHost(stagingUrl, false)).toBe("altaria.proxy.rlwy.net");
    expect(assertDatabaseHost(productionUrl, true)).toBe("hayabusa.proxy.rlwy.net");
    expect(() => assertDatabaseHost(productionUrl, false)).toThrow(/confirm-production/);
    expect(() => assertDatabaseHost(oldProductionUrl, true)).toThrow(/production database/);
    expect(() => assertDatabaseHost(oldProductionUrl, false)).toThrow(/confirm-production/);
    expect(() => assertDatabaseHost(stagingUrl, true)).toThrow(/production database/);
    expect(() => assertDatabaseHost(otherUrl, true)).toThrow(/production database/);
    expect(() => assertDatabaseHost(otherUrl, false)).toThrow(/staging database/);
    try {
      assertDatabaseHost(productionUrl, false);
    } catch (err) {
      expect(String(err)).not.toContain("secret");
      expect(String(err)).not.toContain("postgres://");
    }
  });

  it("dry run lists missing Online Store products and changes nothing", async () => {
    const { deps, calls, writes } = harness(catalogue);
    const report = await runFacebookChannelBackfill(args(), PETSTAGE_CATALOGUE_SHOP, deps);
    expect(calls).toEqual([]);
    expect(writes).toEqual([]);
    expect(report.checked).toBe(4);
    expect(report.alreadyBoth).toBe(1);
    expect(report.wouldAdd).toBe(3);
    expect(report.lines.join("\n")).toContain("you-dont-own-me-t-shirt | You Don't Own Me T-Shirt | Unisex Softstyle T-Shirt | Online Store");
    expect(report.lines.join("\n")).toContain("must-love-dogs-comfort-colors | Must Love Dogs Comfort Colors | Comfort Colors 1717 | Online Store");
    expect(report.lines.join("\n")).toContain("named: You Don't Own Me T-Shirt is missing Facebook & Instagram");
    expect(report.lines.join("\n")).toContain("named: 2 Must Love Dogs listings are missing Facebook & Instagram");
    expect(report.lines.join("\n")).toContain("dry run only: no channel was changed");
  });

  it("apply only adds Facebook & Instagram and records the previous channels", async () => {
    const { deps, calls, writes } = harness(catalogue);
    const report = await runFacebookChannelBackfill(args({ mode: "apply", only: "you-dont-own-me-t-shirt" }), PETSTAGE_CATALOGUE_SHOP, deps);
    expect(report.added).toBe(1);
    expect(calls.map((call) => call.query)).toEqual([ADD_CHANNEL_MUTATION]);
    expect(calls[0].variables).toEqual({
      id: "gid://shopify/Product/101",
      input: [{ publicationId: FACEBOOK_ID }],
    });
    expect(calls.some((call) => /unpublish|productUpdate|inventory|price/i.test(call.query))).toBe(false);
    expect(writes[0].products["101"]).toEqual({
      productId: "101",
      handle: "you-dont-own-me-t-shirt",
      title: "You Don't Own Me T-Shirt",
      channels: ["Online Store"],
    });
    expect(writes.length).toBe(1);
  });

  it("undo removes Facebook & Instagram only from products this script recorded", async () => {
    const { deps, calls } = harness(catalogue);
    deps.readUndo = async () => ({
      shop: PETSTAGE_CATALOGUE_SHOP,
      products: {
        "101": {
          productId: "101",
          handle: "you-dont-own-me-t-shirt",
          title: "You Don't Own Me T-Shirt",
          channels: ["Online Store"],
        },
      },
    });
    const report = await runFacebookChannelBackfill(args({ mode: "undo" }), PETSTAGE_CATALOGUE_SHOP, deps);
    expect(report.removed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].query).toBe(REMOVE_CHANNEL_MUTATION);
    expect(calls[0].variables).toEqual({
      id: "gid://shopify/Product/101",
      input: [{ publicationId: FACEBOOK_ID }],
    });
    expect(JSON.stringify(calls)).not.toMatch(/productUpdate|inventory|price|Online Store/);
  });

  it("stops without a Shopify write when Facebook & Instagram is missing", async () => {
    const { deps, calls, writes, warnings } = harness(catalogue, false);
    await expect(runFacebookChannelBackfill(args({ mode: "apply", only: "you-dont-own-me-t-shirt" }), PETSTAGE_CATALOGUE_SHOP, deps))
      .rejects.toThrow(/publication is missing on petstage.myshopify.com/);
    expect(calls).toEqual([]);
    expect(writes).toEqual([]);
    expect(warnings.join("\n")).toContain("Facebook & Instagram publication is missing");
  });

  it("retries a throttled Shopify call", async () => {
    const waits: number[] = [];
    let attempt = 0;
    const data = await adminGraphql({
      shop: PETSTAGE_CATALOGUE_SHOP,
      token: "test-token",
      query: ADD_CHANNEL_MUTATION,
      variables: { id: "gid://shopify/Product/101", input: [{ publicationId: FACEBOOK_ID }] },
      pace: async () => undefined,
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          return {
            status: 429,
            ok: false,
            headers: { get: () => null },
            json: async () => ({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }),
          };
        }
        return {
          status: 200,
          ok: true,
          headers: { get: () => null },
          json: async () => ({ data: { publishablePublish: { userErrors: [] } } }),
        };
      },
    });
    expect(waits).toEqual([5_000]);
    expect(data).toEqual({ publishablePublish: { userErrors: [] } });
  });
});
