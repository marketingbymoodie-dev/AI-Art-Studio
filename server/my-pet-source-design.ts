/**
 * Stamp My Pet Custom Design shadow products with the catalogue listing they
 * came from, and backfill older shadows when the source can be inferred.
 * Observability only — does not change minting, pricing, or cart behaviour.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { designProducts, myPetRenders, publishedProducts } from "@shared/schema";
import { db } from "./db";
import { paceVendor, shopifyThrottled, vendorRetryDelayMs } from "./vendor-backoff";
import { storage } from "./storage";
import { ensureValidOfflineAccessToken } from "./shopify-offline-token";
import { normalizeMyshopifyShopDomain } from "./shopDomain";
import { jobIdFromMyPetShadowDesignId, myPetSourceTag } from "@shared/myPetSourceDesign";

export { jobIdFromMyPetShadowDesignId, myPetSourceTag };

const SHOPIFY_API = "2025-10";
export const MY_PET_SOURCE_HANDLE_KEY = "source_design_handle";
export const MY_PET_SOURCE_PRODUCT_ID_KEY = "source_design_product_id";
export const MY_PET_SOURCE_METAFIELD_NAMESPACE = "custom";

export type MyPetSourceDesign = {
  handle: string;
  shopifyProductId: string;
  title?: string | null;
};

export type MyPetSourceBackfillSkip = {
  shopifyProductId: string;
  designId: string;
  reason: string;
};

export type MyPetSourceBackfillReport = {
  tagged: number;
  skipped: number;
  failed: number;
  skippedProducts: MyPetSourceBackfillSkip[];
};

async function adminGql(shop: string, token: string, query: string, variables: Record<string, unknown> = {}) {
  for (let attempt = 0; ; attempt++) {
    await paceVendor("shopify");
    const res = await fetch(`https://${shop}/admin/api/${SHOPIFY_API}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json().catch(() => ({}));
    const throttled = shopifyThrottled(json);
    const delay = vendorRetryDelayMs(throttled ? 429 : res.status, res.headers.get("retry-after"), attempt, throttled);
    if (delay != null) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    if (!res.ok || json?.errors?.length) {
      const message = json?.errors?.map((err: { message?: string }) => err.message).filter(Boolean).join("; ");
      throw new Error(message || `Shopify HTTP ${res.status}`);
    }
    return json.data;
  }
}

function productGid(shopifyProductId: string): string {
  const numeric = String(shopifyProductId).replace(/\D/g, "");
  if (!numeric) throw new Error("Missing Shopify product id");
  return `gid://shopify/Product/${numeric}`;
}

async function ensureSourceMetafieldDefinitions(shop: string, token: string): Promise<void> {
  const definitions = [
    {
      name: "Source design handle",
      namespace: MY_PET_SOURCE_METAFIELD_NAMESPACE,
      key: MY_PET_SOURCE_HANDLE_KEY,
      type: "single_line_text_field",
      ownerType: "PRODUCT",
      pin: true,
      description: "Catalogue listing handle this Custom Design was generated from.",
    },
    {
      name: "Source design product ID",
      namespace: MY_PET_SOURCE_METAFIELD_NAMESPACE,
      key: MY_PET_SOURCE_PRODUCT_ID_KEY,
      type: "single_line_text_field",
      ownerType: "PRODUCT",
      pin: true,
      description: "Shopify product ID of the catalogue listing this Custom Design was generated from.",
    },
  ];
  for (const definition of definitions) {
    try {
      const data = await adminGql(
        shop,
        token,
        `mutation CreateSourceDesignDefinition($definition: MetafieldDefinitionInput!) {
          metafieldDefinitionCreate(definition: $definition) {
            createdDefinition { id }
            userErrors { field message code }
          }
        }`,
        { definition },
      );
      const userErrors = data?.metafieldDefinitionCreate?.userErrors || [];
      const hardErrors = userErrors.filter((e: { code?: string }) => e.code !== "TAKEN");
      if (hardErrors.length) {
        console.warn(`[my-pet-source] definition ${definition.key} for ${shop}:`, JSON.stringify(hardErrors));
      }
    } catch (err) {
      console.warn(`[my-pet-source] definition ${definition.key} failed for ${shop}:`, (err as Error)?.message);
    }
  }
}

export async function lookupSourceDesignForListing(
  shop: string,
  shopifyProductId: string,
): Promise<MyPetSourceDesign | null> {
  const productId = String(shopifyProductId || "").replace(/\D/g, "");
  if (!shop || !productId) return null;
  const [row] = await db
    .select({
      handle: designProducts.handle,
      shopifyProductId: designProducts.shopifyProductId,
      title: designProducts.title,
    })
    .from(designProducts)
    .where(and(eq(designProducts.shop, shop), eq(designProducts.shopifyProductId, productId)))
    .limit(1);
  const handle = String(row?.handle || "").trim();
  if (!row?.shopifyProductId || !handle) return null;
  return { handle, shopifyProductId: String(row.shopifyProductId), title: row.title };
}

export async function lookupSourceDesignByHandle(
  shop: string,
  handle: string,
): Promise<MyPetSourceDesign | null> {
  const trimmed = String(handle || "").trim();
  if (!shop || !trimmed) return null;
  const [row] = await db
    .select({
      handle: designProducts.handle,
      shopifyProductId: designProducts.shopifyProductId,
      title: designProducts.title,
    })
    .from(designProducts)
    .where(and(eq(designProducts.shop, shop), eq(designProducts.handle, trimmed)))
    .limit(1);
  const found = String(row?.handle || "").trim();
  if (!row?.shopifyProductId || !found) return null;
  return { handle: found, shopifyProductId: String(row.shopifyProductId), title: row.title };
}

function uniqueHandleInText(text: string, handles: string[]): string | null {
  const haystack = String(text || "");
  if (!haystack) return null;
  const hits = handles.filter((handle) => {
    const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:$|[^a-z0-9-])`, "i").test(haystack);
  });
  return hits.length === 1 ? hits[0] : null;
}

async function readShadowSourceHints(shop: string, token: string, shadowProductId: string): Promise<{
  handle: string | null;
  productId: string | null;
  description: string;
}> {
  const data = await adminGql(shop, token, `
    query($id: ID!) {
      product(id: $id) {
        description
        handleField: metafield(namespace: "custom", key: "source_design_handle") { value }
        idField: metafield(namespace: "custom", key: "source_design_product_id") { value }
      }
    }
  `, { id: productGid(shadowProductId) });
  return {
    handle: String(data?.product?.handleField?.value || "").trim() || null,
    productId: String(data?.product?.idField?.value || "").replace(/\D/g, "") || null,
    description: String(data?.product?.description || ""),
  };
}

export async function lookupSourceDesignForShadowDesignId(
  shop: string,
  designId: string,
): Promise<MyPetSourceDesign | null> {
  const jobId = jobIdFromMyPetShadowDesignId(designId);
  if (!shop || !jobId) return null;
  const renders = await db
    .select({ shopifyProductId: myPetRenders.shopifyProductId })
    .from(myPetRenders)
    .where(and(eq(myPetRenders.shopDomain, shop), eq(myPetRenders.jobId, jobId)));
  const sourceIds = [...new Set(renders.map((row) => String(row.shopifyProductId || "").replace(/\D/g, "")).filter(Boolean))];
  if (sourceIds.length !== 1) return null;
  return lookupSourceDesignForListing(shop, sourceIds[0]);
}

export async function stampMyPetShadowSourceDesign(args: {
  shop: string;
  token: string;
  shadowProductId: string;
  source: MyPetSourceDesign;
}): Promise<void> {
  const handle = String(args.source.handle || "").trim();
  const sourceProductId = String(args.source.shopifyProductId || "").replace(/\D/g, "");
  const shadowProductId = String(args.shadowProductId || "").replace(/\D/g, "");
  if (!handle || !sourceProductId || !shadowProductId) {
    throw new Error("Source design handle and product id are required");
  }
  await ensureSourceMetafieldDefinitions(args.shop, args.token);
  const tagged = await adminGql(args.shop, args.token, `
    mutation($id: ID!, $tags: [String!]!) {
      tagsAdd(id: $id, tags: $tags) { userErrors { message } }
    }
  `, { id: productGid(shadowProductId), tags: [myPetSourceTag(handle)] });
  const tagErrors = tagged?.tagsAdd?.userErrors || [];
  if (tagErrors.length) {
    throw new Error(tagErrors.map((err: { message?: string }) => err.message).filter(Boolean).join("; "));
  }
  const written = await adminGql(args.shop, args.token, `
    mutation($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { message } }
    }
  `, {
    metafields: [
      {
        ownerId: productGid(shadowProductId),
        namespace: MY_PET_SOURCE_METAFIELD_NAMESPACE,
        key: MY_PET_SOURCE_HANDLE_KEY,
        type: "single_line_text_field",
        value: handle,
      },
      {
        ownerId: productGid(shadowProductId),
        namespace: MY_PET_SOURCE_METAFIELD_NAMESPACE,
        key: MY_PET_SOURCE_PRODUCT_ID_KEY,
        type: "single_line_text_field",
        value: sourceProductId,
      },
    ],
  });
  const metaErrors = written?.metafieldsSet?.userErrors || [];
  if (metaErrors.length) {
    throw new Error(metaErrors.map((err: { message?: string }) => err.message).filter(Boolean).join("; "));
  }
}

export async function stampMyPetShadowFromListing(args: {
  shop: string;
  token: string;
  shadowProductId: string;
  sourceShopifyProductId: string;
}): Promise<boolean> {
  const source = await lookupSourceDesignForListing(args.shop, args.sourceShopifyProductId);
  if (!source) return false;
  await stampMyPetShadowSourceDesign({
    shop: args.shop,
    token: args.token,
    shadowProductId: args.shadowProductId,
    source,
  });
  return true;
}

export async function stampMyPetShadowFromDesignId(args: {
  shop: string;
  token: string;
  shadowProductId: string;
  designId: string;
}): Promise<boolean> {
  const source = await lookupSourceDesignForShadowDesignId(args.shop, args.designId);
  if (!source) return false;
  await stampMyPetShadowSourceDesign({
    shop: args.shop,
    token: args.token,
    shadowProductId: args.shadowProductId,
    source,
  });
  return true;
}

/** Best-effort stamp. Never throws into the add-to-cart path. */
export async function stampMyPetShadowBestEffort(args: {
  shop: string;
  token: string;
  shadowProductId: string;
  sourceShopifyProductId?: string | null;
  designId?: string | null;
}): Promise<void> {
  try {
    if (args.sourceShopifyProductId) {
      const stamped = await stampMyPetShadowFromListing({
        shop: args.shop,
        token: args.token,
        shadowProductId: args.shadowProductId,
        sourceShopifyProductId: args.sourceShopifyProductId,
      });
      if (stamped) return;
    }
    if (args.designId) {
      await stampMyPetShadowFromDesignId({
        shop: args.shop,
        token: args.token,
        shadowProductId: args.shadowProductId,
        designId: args.designId,
      });
    }
  } catch (err) {
    console.warn(`[my-pet-source] stamp ${args.shadowProductId} failed:`, (err as Error)?.message);
  }
}

/**
 * Backfill Custom Design shadows whose source listing can be inferred from
 * my_pet_renders.jobId. Skips anything ambiguous. Does not guess.
 */
export async function backfillMyPetSourceDesigns(shopDomain: string): Promise<MyPetSourceBackfillReport> {
  const shop = normalizeMyshopifyShopDomain(shopDomain);
  const report: MyPetSourceBackfillReport = { tagged: 0, skipped: 0, failed: 0, skippedProducts: [] };
  if (!shop) return report;
  const installation = await storage.getShopifyInstallationByShop(shop);
  if (!installation?.accessToken) {
    throw new Error("Shopify token is not stored for this store.");
  }
  const tokenReady = await ensureValidOfflineAccessToken(installation);
  const token = tokenReady.ok ? tokenReady.accessToken : installation.accessToken;

  const listings = await db
    .select({
      handle: designProducts.handle,
      shopifyProductId: designProducts.shopifyProductId,
    })
    .from(designProducts)
    .where(eq(designProducts.shop, shop));
  const knownHandles = listings.map((row) => String(row.handle || "").trim()).filter(Boolean);

  const shadows = await db
    .select({
      shopifyProductId: publishedProducts.shopifyProductId,
      designId: publishedProducts.designId,
    })
    .from(publishedProducts)
    .where(and(eq(publishedProducts.shop, shop), isNotNull(publishedProducts.shopifyProductId)));

  const renders = await db
    .select({
      jobId: myPetRenders.jobId,
      shopifyProductId: myPetRenders.shopifyProductId,
    })
    .from(myPetRenders)
    .where(eq(myPetRenders.shopDomain, shop));
  const sourcesByJob = new Map<string, Set<string>>();
  for (const render of renders) {
    const jobId = String(render.jobId || "").trim();
    const sourceId = String(render.shopifyProductId || "").replace(/\D/g, "");
    if (!jobId || !sourceId) continue;
    const set = sourcesByJob.get(jobId) || new Set<string>();
    set.add(sourceId);
    sourcesByJob.set(jobId, set);
  }

  for (const shadow of shadows) {
    const shadowProductId = String(shadow.shopifyProductId || "").replace(/\D/g, "");
    const designId = String(shadow.designId || "");
    const jobId = jobIdFromMyPetShadowDesignId(designId);
    if (!shadowProductId) {
      report.skipped += 1;
      report.skippedProducts.push({ shopifyProductId: "", designId, reason: "Shadow row has no Shopify product id" });
      continue;
    }
    let source: MyPetSourceDesign | null = null;
    let inferredFrom = "";
    if (jobId && sourcesByJob.has(jobId)) {
      const sourceIds = [...(sourcesByJob.get(jobId) || [])];
      if (sourceIds.length !== 1) {
        report.skipped += 1;
        report.skippedProducts.push({
          shopifyProductId: shadowProductId,
          designId,
          reason: "Run log maps this shadow to more than one source listing",
        });
        continue;
      }
      source = await lookupSourceDesignForListing(shop, sourceIds[0]);
      inferredFrom = "run log";
      if (!source) {
        report.skipped += 1;
        report.skippedProducts.push({
          shopifyProductId: shadowProductId,
          designId,
          reason: "Source listing handle is missing from design_products",
        });
        continue;
      }
    } else {
      let hints: { handle: string | null; productId: string | null; description: string } | null = null;
      try {
        hints = await readShadowSourceHints(shop, token, shadowProductId);
      } catch (err) {
        report.skipped += 1;
        report.skippedProducts.push({
          shopifyProductId: shadowProductId,
          designId,
          reason: err instanceof Error ? err.message : "Could not read Shopify product",
        });
        continue;
      }
      if (hints.productId) {
        source = await lookupSourceDesignForListing(shop, hints.productId);
        inferredFrom = "existing metafields";
      }
      if (!source && hints.handle) {
        source = await lookupSourceDesignByHandle(shop, hints.handle);
        inferredFrom = "existing metafields";
      }
      if (!source && hints.description) {
        const handle = uniqueHandleInText(hints.description, knownHandles);
        if (handle) {
          source = await lookupSourceDesignByHandle(shop, handle);
          inferredFrom = "product description";
        }
      }
      if (!source) {
        // Studio shadows and Custom Design products with no inferable source
        // are skipped. Only My Pet-looking rows with a failed inference are listed.
        const looksLikeMyPet = Boolean(hints.handle || hints.productId || /my pet/i.test(hints.description));
        if (!looksLikeMyPet) continue;
        report.skipped += 1;
        report.skippedProducts.push({
          shopifyProductId: shadowProductId,
          designId,
          reason: "Source design could not be inferred from the run log, existing metafields, or product description",
        });
        continue;
      }
    }
    try {
      await stampMyPetShadowSourceDesign({ shop, token, shadowProductId, source });
      report.tagged += 1;
      console.log(`[my-pet-source] backfill tagged ${shadowProductId} from ${inferredFrom} → ${source.handle}`);
    } catch (err) {
      report.failed += 1;
      report.skippedProducts.push({
        shopifyProductId: shadowProductId,
        designId,
        reason: err instanceof Error ? err.message : "Shopify stamp failed",
      });
    }
  }
  return report;
}
