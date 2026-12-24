/**
 * Shopify sales-channel helpers for cart / Storefront API visibility.
 *
 * Theme `/cart/add.js` only needs Online Store. Creator checkout uses a
 * custom-app Storefront API token, which sees a *different* publication
 * (often named after the app, e.g. "AI Art Studio (Staging)").
 * Unpublishing that channel makes cartCreate return
 * "The merchandise with id gid://shopify/ProductVariant/… does not exist."
 */

import { SHADOW_FETCH_TIMEOUT_MS as ADMIN_FETCH_TIMEOUT_MS } from "./shadow-admin-fetch";

export type PublicationNode = { id: string; name: string };

export function isPosPublication(name: string): boolean {
  const n = String(name || "").toLowerCase();
  return /point of sale|\bpos\b/.test(n);
}

/** Channels the Storefront API / checkout must be able to see. */
export function isCheckoutPublication(name: string): boolean {
  return !isPosPublication(name);
}

/** Shadow products sell through the theme cart. Every other channel stays off. */
export function shadowPublicationPlan(publications: PublicationNode[]): {
  onlineStore: PublicationNode | null;
  others: PublicationNode[];
} {
  const onlineStore = publications.find((pub) => isOnlineStorePublication(pub.name)) || null;
  const others = publications.filter((pub) => !onlineStore || pub.id !== onlineStore.id);
  return { onlineStore, others };
}

export function partitionPublications(publications: PublicationNode[]): {
  checkout: PublicationNode[];
  pos: PublicationNode[];
} {
  const checkout: PublicationNode[] = [];
  const pos: PublicationNode[] = [];
  for (const pub of publications) {
    if (isCheckoutPublication(pub.name)) checkout.push(pub);
    else pos.push(pub);
  }
  return { checkout, pos };
}

export function isMerchandiseMissingError(message: string): boolean {
  return /merchandise with id .* does not exist/i.test(String(message || ""));
}

export function isOnlineStorePublication(name: string): boolean {
  return String(name || "").trim().toLowerCase() === "online store";
}

/** "Facebook & Instagram" and "Facebook and Instagram", ignoring case. */
export function isFacebookInstagramPublication(name: string): boolean {
  const normalized = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized === "facebook and instagram";
}

/** The two catalogue channels. Other channels are left untouched. */
export function catalogueSalesChannels(publications: PublicationNode[]): {
  onlineStore: PublicationNode | null;
  facebookInstagram: PublicationNode | null;
} {
  return {
    onlineStore: publications.find((pub) => isOnlineStorePublication(pub.name)) || null,
    facebookInstagram: publications.find((pub) => isFacebookInstagramPublication(pub.name)) || null,
  };
}

/** Active Petposterous products that still need the Facebook & Instagram channel. */
export function catalogueFacebookBackfillCandidate(product: {
  vendor: string;
  status: string;
  channels: readonly string[];
}): boolean {
  return product.vendor.trim().toLowerCase() === "petposterous"
    && product.status.trim().toUpperCase() === "ACTIVE"
    && !product.channels.some((name) => isFacebookInstagramPublication(name));
}

export type ProductOnlineStoreCheck = {
  publishedOnPublication?: boolean | null;
  status?: string | null;
  publishedAt?: string | null;
  resourcePublications?: {
    edges?: Array<{
      node?: {
        isPublished?: boolean | null;
        publication?: { name?: string | null } | null;
      } | null;
    }>;
  } | null;
} | null;

/** Statuses Ajax /cart/add.js can see. DRAFT membership is not enough. */
export function isStorefrontLiveStatus(status: string | null | undefined): boolean {
  const s = String(status || "").trim().toUpperCase();
  return s === "ACTIVE" || s === "UNLISTED";
}

/** True when Admin already has this product on the Online Store channel. */
export function productIsOnOnlineStore(product: ProductOnlineStoreCheck): boolean {
  if (!product) return false;
  if (product.publishedOnPublication === true) return true;
  const edges = product.resourcePublications?.edges ?? [];
  for (const edge of edges) {
    const name = edge?.node?.publication?.name;
    if (edge?.node?.isPublished && isOnlineStorePublication(String(name || ""))) {
      return true;
    }
  }
  return false;
}

/** Publication membership AND a sellable status — DRAFT + onStore still 422s. */
export function productIsStorefrontLive(product: ProductOnlineStoreCheck): boolean {
  return productIsOnOnlineStore(product) && isStorefrontLiveStatus(product?.status);
}

export class ShadowNotOnStorefrontError extends Error {
  readonly code = "shadow_not_on_storefront" as const;
  constructor(
    message: string,
    readonly productId: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ShadowNotOnStorefrontError";
  }
}

export function creatorMerchandiseMissingMessage(): string {
  return "This product is not available for checkout yet. Please try Add to cart again in a moment.";
}

function adminHeaders(accessToken: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-Shopify-Access-Token": accessToken,
  };
}

async function adminGraphql<T>(
  shop: string,
  accessToken: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const { paceVendor, shopifyThrottled, vendorRetryDelayMs } = await import("./vendor-backoff");
  for (let attempt = 0; ; attempt++) {
    await paceVendor("shopify");
    const res = await fetch(`https://${shop}/admin/api/2025-10/graphql.json`, {
      method: "POST",
      headers: adminHeaders(accessToken),
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(ADMIN_FETCH_TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => ({}))) as {
      data?: T;
      errors?: Array<{ message: string; extensions?: { code?: string } }>;
    };
    const throttled = shopifyThrottled(json);
    const delay = vendorRetryDelayMs(throttled ? 429 : res.status, res.headers.get("retry-after"), attempt, throttled);
    if (delay != null) {
      console.warn(`[shopify-publications] Shopify ${res.status} — retry in ${delay}ms`);
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    if (!res.ok) {
      throw new Error(`Admin GraphQL HTTP ${res.status}`);
    }
    if (json.errors?.length) {
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }
    if (!json.data) throw new Error("Admin GraphQL returned no data");
    return json.data;
  }
}

async function listPublications(shop: string, accessToken: string): Promise<PublicationNode[]> {
  const pubData = await adminGraphql<{
    publications: { edges: Array<{ node: PublicationNode }> };
  }>(shop, accessToken, `{ publications(first: 50) { edges { node { id name } } } }`);
  return (pubData.publications?.edges || []).map((edge) => edge.node).filter((node) => node?.id);
}

async function unpublishOtherChannels(
  shop: string,
  accessToken: string,
  productGid: string,
  others: PublicationNode[],
): Promise<string[]> {
  const unpublished: string[] = [];
  for (const channel of others) {
    try {
      await adminGraphql(
        shop,
        accessToken,
        `mutation publishableUnpublish($id: ID!, $input: [PublicationInput!]!) {
          publishableUnpublish(id: $id, input: $input) {
            userErrors { message }
          }
        }`,
        { id: productGid, input: [{ publicationId: channel.id }] },
      );
      unpublished.push(channel.name);
    } catch (err: any) {
      console.warn(
        `[shopify-publications] unpublish ${channel.name} failed:`,
        err?.message || err,
      );
    }
  }
  return unpublished;
}

/** Remove POS, Shop, and every channel that is not Online Store. Does not republish. */
export async function unpublishShadowFromOtherChannels(
  shop: string,
  accessToken: string,
  productId: string | number,
): Promise<string[]> {
  const numeric = String(productId).replace(/\D/g, "");
  const { others } = shadowPublicationPlan(await listPublications(shop, accessToken));
  return unpublishOtherChannels(shop, accessToken, `gid://shopify/Product/${numeric}`, others);
}

/** Online Store only. Point of Sale, Shop, and any other channel are removed. */
export async function publishShadowToOnlineStoreOnly(
  shop: string,
  accessToken: string,
  productId: string | number,
): Promise<{ published: string[]; unpublished: string[] }> {
  const numeric = String(productId).replace(/\D/g, "");
  const productGid = `gid://shopify/Product/${numeric}`;
  const { onlineStore, others } = shadowPublicationPlan(await listPublications(shop, accessToken));
  const published: string[] = [];
  const unpublished: string[] = [];
  if (!onlineStore) {
    throw new ShadowNotOnStorefrontError("Shop has no Online Store publication", numeric);
  }
  const result = await adminGraphql<{
    publishablePublish: { userErrors: Array<{ message: string }> };
  }>(
    shop,
    accessToken,
    `mutation publishablePublish($id: ID!, $input: [PublicationInput!]!) {
      publishablePublish(id: $id, input: $input) {
        userErrors { message }
      }
    }`,
    { id: productGid, input: [{ publicationId: onlineStore.id }] },
  );
  const errs = result.publishablePublish?.userErrors || [];
  if (errs.length && !errs.some((err) => /already/i.test(err.message))) {
    throw new Error(errs.map((err) => err.message).join("; ") || "Online Store publish failed");
  }
  published.push(onlineStore.name);
  unpublished.push(...(await unpublishOtherChannels(shop, accessToken, productGid, others)));
  return { published, unpublished };
}

/**
 * Creator checkout still needs its custom-app channel.
 * Storefront shadow products use publishShadowToOnlineStoreOnly instead.
 */
export async function publishProductToCheckoutChannels(
  shop: string,
  accessToken: string,
  productId: string | number,
): Promise<{ published: string[]; unpublished: string[] }> {
  const productGid = `gid://shopify/Product/${String(productId).replace(/\D/g, "")}`;
  const nodes = await listPublications(shop, accessToken);
  const { checkout, pos } = partitionPublications(nodes);
  const published: string[] = [];
  const unpublished: string[] = [];

  if (checkout.length > 0) {
    const result = await adminGraphql<{
      publishablePublish: { userErrors: Array<{ message: string }> };
    }>(
      shop,
      accessToken,
      `mutation publishablePublish($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) {
          userErrors { message }
        }
      }`,
      {
        id: productGid,
        input: checkout.map((c) => ({ publicationId: c.id })),
      },
    );
    const errs = result.publishablePublish?.userErrors || [];
    if (errs.length && !errs.some((e) => /already/i.test(e.message))) {
      console.warn(
        `[shopify-publications] publish userErrors for ${productId}:`,
        errs.map((e) => e.message).join("; "),
      );
    } else {
      published.push(...checkout.map((c) => c.name));
    }
  }

  for (const channel of pos) {
    try {
      await adminGraphql(
        shop,
        accessToken,
        `mutation publishableUnpublish($id: ID!, $input: [PublicationInput!]!) {
          publishableUnpublish(id: $id, input: $input) {
            userErrors { message }
          }
        }`,
        { id: productGid, input: [{ publicationId: channel.id }] },
      );
      unpublished.push(channel.name);
    } catch (e: any) {
      console.warn(
        `[shopify-publications] unpublish ${channel.name} failed:`,
        e?.message || e,
      );
    }
  }

  return { published, unpublished };
}

async function restPublishProduct(
  shop: string,
  accessToken: string,
  productId: string,
): Promise<void> {
  const res = await fetch(`https://${shop}/admin/api/2025-10/products/${productId}.json`, {
    method: "PUT",
    headers: adminHeaders(accessToken),
    body: JSON.stringify({ product: { id: Number(productId), published: true } }),
    signal: AbortSignal.timeout(ADMIN_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new ShadowNotOnStorefrontError(
      `REST published:true failed HTTP ${res.status}`,
      productId,
      t.slice(0, 240),
    );
  }
}

const onlineStorePublicationCache = new Map<string, { node: PublicationNode; expiresAt: number }>();
const ONLINE_STORE_PUBLICATION_TTL_MS = 10 * 60 * 1000;

async function readOnlineStorePublication(
  shop: string,
  accessToken: string,
): Promise<PublicationNode> {
  const cached = onlineStorePublicationCache.get(shop);
  if (cached && cached.expiresAt > Date.now()) return cached.node;
  const pubData = await adminGraphql<{
    publications: { edges: Array<{ node: PublicationNode }> };
  }>(shop, accessToken, `{ publications(first: 50) { edges { node { id name } } } }`);
  const nodes = (pubData.publications?.edges || []).map((e) => e.node);
  const onlineStore = nodes.find((n) => isOnlineStorePublication(n.name));
  if (!onlineStore) {
    throw new ShadowNotOnStorefrontError("Shop has no Online Store publication", "unknown", nodes);
  }
  onlineStorePublicationCache.set(shop, {
    node: onlineStore,
    expiresAt: Date.now() + ONLINE_STORE_PUBLICATION_TTL_MS,
  });
  return onlineStore;
}

async function publishToChannel(
  shop: string,
  accessToken: string,
  productGid: string,
  channel: PublicationNode,
): Promise<void> {
  const result = await adminGraphql<{
    publishablePublish: { userErrors: Array<{ message: string }> };
  }>(
    shop,
    accessToken,
    `mutation publishablePublish($id: ID!, $input: [PublicationInput!]!) {
      publishablePublish(id: $id, input: $input) {
        userErrors { message }
      }
    }`,
    { id: productGid, input: [{ publicationId: channel.id }] },
  );
  const errors = (result.publishablePublish?.userErrors || []).filter((err) => !/already/i.test(err.message));
  if (errors.length) {
    throw new Error(errors.map((err) => err.message).join("; ") || `${channel.name} publish failed`);
  }
}

/**
 * Active catalogue products go on Online Store and Facebook & Instagram.
 * Both publishes are additive. No other channel is removed.
 * A missing or failed Facebook & Instagram channel is a warning. Online Store is required.
 */
export async function publishCatalogueProductToOnlineStore(
  shop: string,
  accessToken: string,
  productId: string | number,
): Promise<void> {
  const numeric = String(productId || "").replace(/\D/g, "");
  if (!numeric) throw new Error("Online Store publish needs a Shopify product id.");
  const productGid = `gid://shopify/Product/${numeric}`;
  const channels = catalogueSalesChannels(await listPublications(shop, accessToken));
  if (!channels.onlineStore) {
    throw new Error("Shop has no Online Store publication");
  }
  await publishToChannel(shop, accessToken, productGid, channels.onlineStore);
  if (!channels.facebookInstagram) {
    console.warn(`[shopify-publications] Facebook & Instagram publication is missing on ${shop} for product ${numeric}`);
    return;
  }
  try {
    await publishToChannel(shop, accessToken, productGid, channels.facebookInstagram);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[shopify-publications] Facebook & Instagram publish failed on ${shop} for product ${numeric}: ${message}`);
  }
}

/** Adds Facebook & Instagram only. Does not publish or remove any other channel. */
export async function publishCatalogueFacebookInstagram(
  shop: string,
  accessToken: string,
  productId: string | number,
): Promise<"published" | "missing" | "failed"> {
  const numeric = String(productId || "").replace(/\D/g, "");
  if (!numeric) throw new Error("Facebook & Instagram publish needs a Shopify product id.");
  const channels = catalogueSalesChannels(await listPublications(shop, accessToken));
  if (!channels.facebookInstagram) {
    console.warn(`[shopify-publications] Facebook & Instagram publication is missing on ${shop} for product ${numeric}`);
    return "missing";
  }
  try {
    await publishToChannel(shop, accessToken, `gid://shopify/Product/${numeric}`, channels.facebookInstagram);
    return "published";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[shopify-publications] Facebook & Instagram publish failed on ${shop} for product ${numeric}: ${message}`);
    return "failed";
  }
}

export async function readProductOnlineStoreState(opts: {
  shop: string;
  accessToken: string;
  productId: string | number;
}): Promise<{
  onStore: boolean;
  live: boolean;
  status: string | null;
  publishedAt: string | null;
}> {
  const productId = String(opts.productId || "").replace(/\D/g, "");
  if (!productId) return { onStore: false, live: false, status: null, publishedAt: null };
  const productGid = `gid://shopify/Product/${productId}`;
  const onlineStore = await readOnlineStorePublication(opts.shop, opts.accessToken);
  const data = await adminGraphql<{
    product: ProductOnlineStoreCheck;
  }>(
    opts.shop,
    opts.accessToken,
    `query($id: ID!, $pub: ID!) {
      product(id: $id) {
        status
        publishedAt
        publishedOnPublication(publicationId: $pub)
        resourcePublications(first: 20) {
          edges { node { isPublished publication { id name } } }
        }
      }
    }`,
    { id: productGid, pub: onlineStore.id },
  );
  return {
    onStore: productIsOnOnlineStore(data.product),
    live: productIsStorefrontLive(data.product),
    status: data.product?.status ?? null,
    publishedAt: data.product?.publishedAt ?? null,
  };
}

async function repairShadowProductStatus(opts: {
  shop: string;
  accessToken: string;
  productId: string;
  fromStatus: string | null;
}): Promise<string | null> {
  const productGid = `gid://shopify/Product/${opts.productId}`;
  for (const next of ["UNLISTED", "ACTIVE"] as const) {
    const result = await adminGraphql<{
      productUpdate: {
        product?: { status?: string | null; publishedAt?: string | null } | null;
        userErrors: Array<{ message: string }>;
      };
    }>(
      opts.shop,
      opts.accessToken,
      `mutation productUpdate($product: ProductUpdateInput!) {
        productUpdate(product: $product) {
          product { status publishedAt }
          userErrors { field message }
        }
      }`,
      { product: { id: productGid, status: next } },
    );
    const errs = result.productUpdate?.userErrors || [];
    if (errs.length) {
      console.warn(
        `[shopify-publications] status ${opts.fromStatus} → ${next} rejected for ${opts.productId}:`,
        errs.map((e) => e.message).join("; "),
      );
      continue;
    }
    const landed = result.productUpdate?.product?.status || next;
    console.log(
      `[shopify-publications] status ${opts.fromStatus} → ${landed} (repair) product=${opts.productId}`,
    );
    return landed;
  }
  return null;
}

/**
 * Publish a shadow to Online Store only and remove every other channel.
 * If Admin already reports the product on Online Store, do not republish it —
 * Ajax replica lag is a storefront poll, not another Admin write.
 */
export async function ensureProductOnOnlineStore(opts: {
  shop: string;
  accessToken: string;
  productId: string | number;
}): Promise<{ published: string[]; skipped: boolean }> {
  const productId = String(opts.productId || "").replace(/\D/g, "");
  if (!productId) {
    throw new ShadowNotOnStorefrontError("Shadow publish skipped — missing productId", "unknown");
  }

  let before = await readProductOnlineStoreState({
    shop: opts.shop,
    accessToken: opts.accessToken,
    productId,
  });
  if (before.live) {
    const unpublished = await unpublishShadowFromOtherChannels(opts.shop, opts.accessToken, productId);
    console.log(
      `[shopify-publications] Product ${productId} already live on Online Store (status=${before.status}) — kept Online Store, removed ${unpublished.join(", ") || "no other channels"}`,
    );
    return { published: [], skipped: true };
  }
  if (before.status && !isStorefrontLiveStatus(before.status)) {
    await repairShadowProductStatus({
      shop: opts.shop,
      accessToken: opts.accessToken,
      productId,
      fromStatus: before.status,
    });
    before = await readProductOnlineStoreState({
      shop: opts.shop,
      accessToken: opts.accessToken,
      productId,
    });
  }

  const published = await publishShadowToOnlineStoreOnly(opts.shop, opts.accessToken, productId);
  let after = await readProductOnlineStoreState({
    shop: opts.shop,
    accessToken: opts.accessToken,
    productId,
  });
  if (!after.live) {
    console.warn(
      `[shopify-publications] GraphQL publish did not land live for ${productId} (status=${after.status} publishedAt=${after.publishedAt}) — REST published:true fallback`,
    );
    await restPublishProduct(opts.shop, opts.accessToken, productId);
    if (after.status && !isStorefrontLiveStatus(after.status)) {
      await repairShadowProductStatus({
        shop: opts.shop,
        accessToken: opts.accessToken,
        productId,
        fromStatus: after.status,
      });
    }
    await publishShadowToOnlineStoreOnly(opts.shop, opts.accessToken, productId);
    after = await readProductOnlineStoreState({
      shop: opts.shop,
      accessToken: opts.accessToken,
      productId,
    });
  }
  if (!after.live) {
    throw new ShadowNotOnStorefrontError(
      `Shadow product ${productId} is not live on the Online Store (status=${after.status || "unknown"} publishedAt=${after.publishedAt})`,
      productId,
      after,
    );
  }
  console.log(
    `[shopify-publications] Online Store confirmed for product ${productId} status=${after.status} publishedAt=${after.publishedAt}`,
  );
  return { published: published.published, skipped: false };
}

/** Look up a variant's product and publish it to checkout / Storefront API channels. */
export async function ensureVariantPublishedForStorefrontApi(
  shop: string,
  accessToken: string,
  variantId: string,
): Promise<{ productId: string | null; ok: boolean }> {
  const numeric = String(variantId || "").replace(/\D/g, "");
  if (!numeric) return { productId: null, ok: false };
  const res = await fetch(`https://${shop}/admin/api/2025-10/variants/${numeric}.json`, {
    headers: adminHeaders(accessToken),
  });
  if (!res.ok) {
    console.warn(
      `[shopify-publications] variant ${numeric} lookup ${res.status} on ${shop}`,
    );
    return { productId: null, ok: false };
  }
  const json = (await res.json()) as { variant?: { product_id?: number | string } };
  const productId = json.variant?.product_id ? String(json.variant.product_id) : null;
  if (!productId) return { productId: null, ok: false };
  await publishProductToCheckoutChannels(shop, accessToken, productId);
  return { productId, ok: true };
}
