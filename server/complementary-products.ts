/**
 * When a design's second shirt is published, point the two listings at each other.
 * Softstyle Tee pairs with the Garment-Dyed T-shirt of the same design name.
 */
import { eq, inArray } from "drizzle-orm";
import { complementaryPartner, type ShirtListing } from "@shared/complementaryShirts";
import { designProducts, productTypes } from "@shared/schema";
import { db } from "./db";
import { normalizeMyshopifyShopDomain } from "./shopDomain";
import { paceVendor, shopifyThrottled, vendorRetryDelayMs } from "./vendor-backoff";

const SHOPIFY_API = "2025-10";
const NAMESPACE = "shopify--discovery--product_recommendation";
const KEY = "complementary_products";

async function adminGql(shop: string, token: string, query: string, variables: Record<string, unknown>) {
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
    if (!res.ok || json?.errors) {
      const errors = json?.errors;
      const message = Array.isArray(errors)
        ? errors.map((err: { message?: string }) => err.message).filter(Boolean).join("; ")
        : "";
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

export async function pairComplementaryShirt(args: {
  shop: string;
  token: string;
  shopifyProductId: string;
  title: string;
  productTypeName: string;
  status: string;
}): Promise<void> {
  const domains = [...new Set([args.shop, normalizeMyshopifyShopDomain(args.shop)].filter(Boolean))];
  if (!domains.length) return;
  const rows = await db
    .select({
      title: designProducts.title,
      shopifyProductId: designProducts.shopifyProductId,
      status: designProducts.status,
      productType: productTypes.name,
    })
    .from(designProducts)
    .innerJoin(productTypes, eq(productTypes.id, designProducts.productTypeId))
    .where(inArray(designProducts.shop, domains));
  const listings: ShirtListing[] = rows
    .filter((row) => row.shopifyProductId && row.productType)
    .map((row) => ({
      title: row.title,
      productType: String(row.productType),
      shopifyProductId: String(row.shopifyProductId),
      status: row.status,
    }));
  const current: ShirtListing = {
    title: args.title,
    productType: args.productTypeName,
    shopifyProductId: args.shopifyProductId,
    status: args.status,
  };
  const partner = complementaryPartner(current, listings);
  if (!partner) return;
  const valueFor = (shopifyProductId: string) => JSON.stringify([productGid(shopifyProductId)]);
  const data = await adminGql(
    normalizeMyshopifyShopDomain(args.shop) || args.shop,
    args.token,
    `mutation ($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { message } }
    }`,
    {
      metafields: [
        {
          ownerId: productGid(current.shopifyProductId),
          namespace: NAMESPACE,
          key: KEY,
          type: "list.product_reference",
          value: valueFor(partner.shopifyProductId),
        },
        {
          ownerId: productGid(partner.shopifyProductId),
          namespace: NAMESPACE,
          key: KEY,
          type: "list.product_reference",
          value: valueFor(current.shopifyProductId),
        },
      ],
    },
  );
  const errors = data?.metafieldsSet?.userErrors || [];
  if (errors.length) throw new Error(errors.map((err: { message?: string }) => err.message).filter(Boolean).join("; "));
}
