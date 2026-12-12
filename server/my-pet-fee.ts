/**
 * My Pet generation fee as its own hidden variant.
 *
 * The shirt shadow stays at the catalogue price. This variant's shop price is
 * the configured fee, and each market price list gets that fee as a fixed
 * presentment price so Shopify does not convert-and-round it again. Prices
 * are rewritten about once a day from Shopify's published currency rates.
 *
 * The design stays on the shirt line (`_appai_my_pet_render_id`). This variant
 * is only the fee. Callers must not copy the render id onto it.
 */
import { shopifyStatusForVisibility } from "@shared/productVisibility";
import {
  currencyDecimalPlaces,
  decimalPlacesFromShopifyError,
  feeForCurrency,
  formatFeeAmount,
  parseShopifyCurrencyRates,
  presentmentPerShopUnit,
  roundFeeUp,
} from "@shared/myPetFee";
import { confirmShadowInventoryContinue } from "./shadow-variant-purchasable";
import { publishShadowToOnlineStoreOnly } from "./shopify-publications";

const FEE_HANDLE = "appai-my-pet-design-fee";
const FEE_TAG = "appai-my-pet-fee";
const META_NAMESPACE = "ai_art_studio";
const META_KEY = "my_pet_fee";
const REFRESH_MS = 24 * 60 * 60 * 1000;
const ADMIN = "2025-10";

export type MyPetFeeQuote = {
  variantId: string;
  currency: string;
  amount: string;
  decimals: number;
  /** True when this amount is the fixed price Shopify will charge. */
  fixed: boolean;
};

type StoredFee = {
  variantId: string;
  productId: string;
  shopCurrency: string;
  surchargeCents: number;
  refreshedAt: number;
  prices: Record<string, string>;
};

const memory = new Map<string, StoredFee>();
const inflight = new Map<string, Promise<StoredFee | null>>();
let ratesCache: { at: number; rates: Record<string, number> } | null = null;

type Gql = { data?: any; errors?: Array<{ message?: string }> };

async function adminGraphql(shop: string, token: string, query: string, variables?: Record<string, unknown>): Promise<Gql> {
  const res = await fetch(`https://${shop}/admin/api/${ADMIN}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": token,
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as Gql;
  if (!res.ok) {
    throw new Error(`Shopify GraphQL HTTP ${res.status}`);
  }
  return json;
}

function storedFromMetafield(value: string): StoredFee | null {
  try {
    const parsed = JSON.parse(value) as StoredFee;
    if (!parsed?.variantId || !parsed.prices || !parsed.shopCurrency) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function readStored(shop: string, token: string): Promise<{ shopId: string; currency: string; stored: StoredFee | null }> {
  const json = await adminGraphql(
    shop,
    token,
    `query {
      shop {
        id
        currencyCode
        metafield(namespace: "${META_NAMESPACE}", key: "${META_KEY}") { value }
      }
    }`,
  );
  const shopNode = json.data?.shop;
  const shopId = String(shopNode?.id || "");
  const currency = String(shopNode?.currencyCode || "").trim().toUpperCase();
  const stored = storedFromMetafield(String(shopNode?.metafield?.value || ""));
  return { shopId, currency, stored };
}

async function writeStored(shop: string, token: string, shopId: string, stored: StoredFee): Promise<void> {
  if (!shopId) return;
  const json = await adminGraphql(
    shop,
    token,
    `mutation($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { message } }
    }`,
    {
      metafields: [{
        ownerId: shopId,
        namespace: META_NAMESPACE,
        key: META_KEY,
        type: "json",
        value: JSON.stringify(stored),
      }],
    },
  );
  const errors = json.data?.metafieldsSet?.userErrors || [];
  if (errors.length) {
    console.warn("[my-pet-fee] could not store fee prices:", errors.map((e: { message?: string }) => e.message).join("; "));
  }
}

async function shopifyRates(shop: string): Promise<Record<string, number>> {
  if (ratesCache && Date.now() - ratesCache.at < 12 * 60 * 60 * 1000) return ratesCache.rates;
  try {
    const res = await fetch(`https://${shop}/services/javascripts/currencies.js`, {
      signal: AbortSignal.timeout(10_000),
    });
    const text = res.ok ? await res.text() : "";
    const rates = parseShopifyCurrencyRates(text);
    if (rates.USD) {
      ratesCache = { at: Date.now(), rates };
      return rates;
    }
  } catch (err) {
    console.warn("[my-pet-fee] currency rates unavailable:", (err as Error)?.message);
  }
  return ratesCache?.rates || {};
}

async function findFeeProduct(shop: string, token: string): Promise<{ productId: string; variantId: string } | null> {
  const json = await adminGraphql(
    shop,
    token,
    `query {
      products(first: 1, query: "handle:${FEE_HANDLE}") {
        nodes { id handle variants(first: 1) { nodes { id } } }
      }
    }`,
  );
  const node = json.data?.products?.nodes?.[0];
  const productId = String(node?.id || "").replace(/\D/g, "");
  const variantId = String(node?.variants?.nodes?.[0]?.id || "").replace(/\D/g, "");
  if (!productId || !variantId) return null;
  return { productId, variantId };
}

async function createFeeProduct(shop: string, token: string, shopAmount: string): Promise<{ productId: string; variantId: string }> {
  const res = await fetch(`https://${shop}/admin/api/${ADMIN}/products.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": token,
    },
    body: JSON.stringify({
      product: {
        title: "My Pet design fee",
        handle: FEE_HANDLE,
        status: shopifyStatusForVisibility("hidden"),
        tags: FEE_TAG,
        product_type: "My Pet fee",
        variants: [{
          price: shopAmount,
          taxable: true,
          requires_shipping: false,
          inventory_management: null,
          inventory_policy: "continue",
          fulfillment_service: "manual",
          sku: FEE_TAG,
        }],
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`fee product create HTTP ${res.status}`);
  }
  const productId = String(body?.product?.id || "").replace(/\D/g, "");
  const variantId = String(body?.product?.variants?.[0]?.id || "").replace(/\D/g, "");
  if (!productId || !variantId) throw new Error("fee product create returned no variant");
  return { productId, variantId };
}

async function writeShopPrice(shop: string, token: string, variantId: string, shopAmount: string): Promise<void> {
  const res = await fetch(`https://${shop}/admin/api/${ADMIN}/variants/${variantId}.json`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": token,
    },
    body: JSON.stringify({ variant: { id: Number(variantId), price: shopAmount } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`fee variant price HTTP ${res.status}`);
}

async function hideFromSearch(shop: string, token: string, productId: string): Promise<void> {
  await adminGraphql(
    shop,
    token,
    `mutation($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { message } }
    }`,
    {
      metafields: [{
        ownerId: `gid://shopify/Product/${productId}`,
        namespace: "seo",
        key: "hidden",
        type: "number_integer",
        value: "1",
      }],
    },
  );
}

type PriceListRef = { id: string; currency: string; publicationId: string };
type BareCatalog = { catalogId: string; currency: string; publicationId: string };

async function listMarketCatalogs(shop: string, token: string): Promise<{ lists: PriceListRef[]; bare: BareCatalog[] }> {
  const json = await adminGraphql(
    shop,
    token,
    `query {
      catalogs(first: 50, type: MARKET) {
        nodes {
          id
          publication { id }
          priceList { id currency }
          ... on MarketCatalog {
            markets(first: 5) {
              nodes { currencySettings { baseCurrency { currencyCode } } }
            }
          }
        }
      }
    }`,
  );
  if (json.errors?.length) {
    console.warn("[my-pet-fee] price lists unavailable:", json.errors.map((e) => e.message).join("; "));
    return { lists: [], bare: [] };
  }
  const nodes = json.data?.catalogs?.nodes || [];
  const lists: PriceListRef[] = [];
  const bare: BareCatalog[] = [];
  for (const node of nodes) {
    const publicationId = String(node?.publication?.id || "");
    const id = String(node?.priceList?.id || "");
    const listed = String(node?.priceList?.currency || "").trim().toUpperCase();
    if (id && listed) {
      lists.push({ id, currency: listed, publicationId });
      continue;
    }
    const code = String(node?.markets?.nodes?.[0]?.currencySettings?.baseCurrency?.currencyCode || "")
      .trim()
      .toUpperCase();
    const catalogId = String(node?.id || "");
    if (catalogId && code) bare.push({ catalogId, currency: code, publicationId });
  }
  if (bare.length) {
    console.warn(
      `[my-pet-fee] ${bare.length} market catalog(s) have no price list (${bare.map((row) => row.currency).join(",")}); creating a 0% list so the fee can be fixed`,
    );
  }
  return { lists, bare };
}

/** A 0% parent adjustment leaves every other product on calculated market prices. Only the fee variant is fixed. */
async function ensureZeroPriceList(shop: string, token: string, catalog: BareCatalog): Promise<PriceListRef | null> {
  const json = await adminGraphql(
    shop,
    token,
    `mutation($input: PriceListCreateInput!) {
      priceListCreate(input: $input) {
        priceList { id currency }
        userErrors { message }
      }
    }`,
    {
      input: {
        name: `AppAI My Pet fee ${catalog.currency}`,
        currency: catalog.currency,
        catalogId: catalog.catalogId,
        parent: { adjustment: { type: "PERCENTAGE_DECREASE", value: 0 } },
      },
    },
  );
  const errors = json.data?.priceListCreate?.userErrors || [];
  const top = (json.errors || []).map((e) => e.message || "").filter(Boolean);
  if (top.length || errors.length) {
    console.warn(
      `[my-pet-fee] could not create ${catalog.currency} price list:`,
      [...top, ...errors.map((e: { message?: string }) => e.message || "")].filter(Boolean).join("; "),
    );
    return null;
  }
  const id = String(json.data?.priceListCreate?.priceList?.id || "");
  const currency = String(json.data?.priceListCreate?.priceList?.currency || catalog.currency).toUpperCase();
  if (!id) return null;
  return { id, currency, publicationId: catalog.publicationId };
}

function formatFixed(major: number, decimals: number): string {
  return formatFeeAmount(roundFeeUp(major, decimals), decimals);
}

async function addFixedPrice(
  shop: string,
  token: string,
  list: PriceListRef,
  variantGid: string,
  major: number,
): Promise<{ ok: boolean; amount: string; decimals: number }> {
  let decimals = currencyDecimalPlaces(list.currency);
  let amount = formatFixed(major, decimals);
  for (let attempt = 0; attempt < 2; attempt++) {
    const json = await adminGraphql(
      shop,
      token,
      `mutation($priceListId: ID!, $prices: [PriceListPriceInput!]!) {
        priceListFixedPricesAdd(priceListId: $priceListId, prices: $prices) {
          userErrors { message }
        }
      }`,
      {
        priceListId: list.id,
        prices: [{
          variantId: variantGid,
          price: { amount, currencyCode: list.currency },
        }],
      },
    );
    const top = (json.errors || []).map((e) => e.message || "").filter(Boolean);
    if (top.length) {
      console.warn(`[my-pet-fee] fixed price ${list.currency} skipped:`, top.join("; "));
      return { ok: false, amount, decimals };
    }
    const userErrors = json.data?.priceListFixedPricesAdd?.userErrors || [];
    if (!userErrors.length) return { ok: true, amount, decimals };
    const message = userErrors.map((e: { message?: string }) => e.message || "").join("; ");
    const places = decimalPlacesFromShopifyError(message);
    if (places == null || places === decimals) {
      console.warn(`[my-pet-fee] fixed price ${list.currency} rejected:`, message);
      return { ok: false, amount, decimals };
    }
    decimals = places;
    amount = formatFixed(major, decimals);
  }
  return { ok: false, amount, decimals };
}

async function buildFee(
  shop: string,
  token: string,
  surchargeCents: number,
  create: boolean,
): Promise<StoredFee | null> {
  const cents = Math.round(surchargeCents);
  if (cents <= 0) return null;
  const remembered = memory.get(shop);
  if (
    remembered
    && remembered.surchargeCents === cents
    && Date.now() - remembered.refreshedAt < REFRESH_MS
  ) {
    return remembered;
  }
  const { shopId, currency: shopCurrencyRaw, stored } = await readStored(shop, token);
  const shopCurrency = shopCurrencyRaw || stored?.shopCurrency || "USD";
  const fresh = stored
    && stored.surchargeCents === cents
    && Date.now() - Number(stored.refreshedAt || 0) < REFRESH_MS
    && stored.variantId;
  if (fresh && stored) {
    memory.set(shop, stored);
    return stored;
  }

  let product = await findFeeProduct(shop, token);
  const shopDecimals = currencyDecimalPlaces(shopCurrency);
  const shopAmount = feeForCurrency({ surchargeCents: cents, rate: 1, decimalPlaces: shopDecimals });
  if (!product) {
    if (!create) return null;
    product = await createFeeProduct(shop, token, shopAmount);
  } else if (shopAmount !== stored?.prices?.[shopCurrency] || stored?.surchargeCents !== cents) {
    await writeShopPrice(shop, token, product.variantId, shopAmount);
  }
  if (!stored) {
    await confirmShadowInventoryContinue({
      shop,
      token,
      variantId: product.variantId,
      productId: product.productId,
    });
    await publishShadowToOnlineStoreOnly(shop, token, product.productId);
    await hideFromSearch(shop, token, product.productId).catch((err) => {
      console.warn("[my-pet-fee] seo.hidden skipped:", (err as Error)?.message);
    });
  }

  const rates = await shopifyRates(shop);
  const prices: Record<string, string> = { [shopCurrency]: shopAmount };
  const found = await listMarketCatalogs(shop, token).catch((err) => {
    console.warn("[my-pet-fee] price list lookup failed:", (err as Error)?.message);
    return { lists: [] as PriceListRef[], bare: [] as BareCatalog[] };
  });
  const lists = found.lists;
  for (const catalog of found.bare) {
    if (catalog.currency === shopCurrency) continue;
    const created = await ensureZeroPriceList(shop, token, catalog);
    if (created) lists.push(created);
  }
  const variantGid = `gid://shopify/ProductVariant/${product.variantId}`;
  const publicationIds = [...new Set(lists.map((list) => list.publicationId).filter(Boolean))];
  if (publicationIds.length) {
    const published = await adminGraphql(
      shop,
      token,
      `mutation($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) { userErrors { message } }
      }`,
      {
        id: `gid://shopify/Product/${product.productId}`,
        input: publicationIds.map((publicationId) => ({ publicationId })),
      },
    ).catch((err) => {
      console.warn("[my-pet-fee] market publish skipped:", (err as Error)?.message);
      return null;
    });
    const publishErrors = (published?.data?.publishablePublish?.userErrors || [])
      .map((e: { message?: string }) => e.message || "")
      .filter((message: string) => message && !/already/i.test(message));
    if (publishErrors.length) console.warn("[my-pet-fee] market publish:", publishErrors.join("; "));
  }
  for (const list of lists) {
    const rate = list.currency === shopCurrency ? 1 : presentmentPerShopUnit(rates, shopCurrency, list.currency);
    if (!(rate > 0)) continue;
    const major = (cents / 100) * rate;
    const written = await addFixedPrice(shop, token, list, variantGid, major);
    if (written.ok) prices[list.currency] = written.amount;
  }

  const next: StoredFee = {
    variantId: product.variantId,
    productId: product.productId,
    shopCurrency,
    surchargeCents: cents,
    refreshedAt: Date.now(),
    prices,
  };
  memory.set(shop, next);
  await writeStored(shop, token, shopId, next).catch((err) => {
    console.warn("[my-pet-fee] metafield skipped:", (err as Error)?.message);
  });
  console.log(
    `[my-pet-fee] ${shop} variant=${product.variantId} shop=${shopAmount} ${shopCurrency} markets=${Object.keys(prices).join(",")}`,
  );
  return next;
}

function loadFee(shop: string, token: string, surchargeCents: number, create: boolean): Promise<StoredFee | null> {
  const existing = inflight.get(shop);
  if (existing) return existing;
  const run = buildFee(shop, token, surchargeCents, create).finally(() => inflight.delete(shop));
  inflight.set(shop, run);
  return run;
}

export async function quoteMyPetFee(opts: {
  shop: string;
  token: string;
  surchargeCents: number;
  currency?: string;
}): Promise<MyPetFeeQuote | null> {
  const shop = String(opts.shop || "").trim();
  const token = String(opts.token || "").trim();
  if (!shop || !token) return null;
  const stored = await loadFee(shop, token, opts.surchargeCents, true);
  if (!stored) return null;
  const requested = String(opts.currency || stored.shopCurrency).trim().toUpperCase() || stored.shopCurrency;
  const fixed = Boolean(stored.prices[requested]);
  return {
    variantId: stored.variantId,
    currency: requested,
    amount: fixed ? stored.prices[requested] : "",
    decimals: currencyDecimalPlaces(requested),
    fixed,
  };
}

/** Daily refresh. Does not create a fee product for a shop that has never asked for one. */
export async function refreshExistingMyPetFee(opts: {
  shop: string;
  token: string;
  surchargeCents: number;
}): Promise<void> {
  const shop = String(opts.shop || "").trim();
  const token = String(opts.token || "").trim();
  if (!shop || !token || Math.round(opts.surchargeCents) <= 0) return;
  await loadFee(shop, token, opts.surchargeCents, false);
}
