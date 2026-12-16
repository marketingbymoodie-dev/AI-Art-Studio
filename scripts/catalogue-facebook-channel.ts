/**
 * List active Petposterous products that are not on Facebook & Instagram.
 *
 * Dry run is the default and changes nothing. --apply adds that one channel.
 * Staging shops only. The live Petposterous shop is refused.
 *
 *   npx tsx scripts/catalogue-facebook-channel.ts
 *   npx tsx scripts/catalogue-facebook-channel.ts --apply
 */
import "dotenv/config";
import pg from "pg";
import {
  PETPOSTEROUS_CATALOGUE_SHOP,
  PETSTAGE_CATALOGUE_SHOP,
  STAGING_CATALOGUE_SHOP,
} from "@shared/operatorCatalogue";
import {
  catalogueFacebookBackfillCandidate,
  isFacebookInstagramPublication,
  publishCatalogueFacebookInstagram,
} from "../server/shopify-publications";

const { Client } = pg;
const STAGING_SHOPS = [STAGING_CATALOGUE_SHOP, PETSTAGE_CATALOGUE_SHOP];
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 2_000;

type ListedProduct = {
  id: string;
  title: string;
  productType: string;
  vendor: string;
  status: string;
  channels: string[];
};

function hostOf(connectionString: string): string {
  return new URL(connectionString).hostname.toLowerCase();
}

function stagingDatabaseUrl(): string {
  const url = process.env.DATABASE_URL || "";
  if (!url) throw new Error("DATABASE_URL is missing.");
  const host = hostOf(url);
  if (!host.includes("altaria") || host.includes("switchyard")) {
    throw new Error("Refused: the local database is not the staging database.");
  }
  return url;
}

function redact(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database]").slice(0, 240);
}

async function shopifyGraphql<T>(shop: string, accessToken: string, query: string, variables?: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://${shop}/admin/api/2025-10/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": accessToken,
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json() as { data?: T; errors?: Array<{ message?: string }> };
  if (!res.ok || json.errors?.length || !json.data) {
    throw new Error(json.errors?.map((err) => err.message).filter(Boolean).join("; ") || `Shopify HTTP ${res.status}`);
  }
  return json.data;
}

async function listActiveProducts(shop: string, accessToken: string): Promise<ListedProduct[]> {
  const products: ListedProduct[] = [];
  let cursor: string | null = null;
  for (;;) {
    const data: {
      products?: {
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
        edges?: Array<{
          node?: {
            id?: string;
            title?: string;
            productType?: string;
            vendor?: string;
            status?: string;
            resourcePublications?: {
              edges?: Array<{ node?: { isPublished?: boolean; publication?: { name?: string | null } | null } | null }>;
            };
          };
        }>;
      };
    } = await shopifyGraphql(shop, accessToken, `query($cursor: String, $search: String!) {
      products(first: 50, after: $cursor, query: $search) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            title
            productType
            vendor
            status
            resourcePublications(first: 50) {
              edges { node { isPublished publication { name } } }
            }
          }
        }
      }
    }`, { cursor, search: 'vendor:"Petposterous" status:active' });
    for (const edge of data.products?.edges || []) {
      const node = edge.node;
      if (!node?.id) continue;
      const channels = (node.resourcePublications?.edges || [])
        .filter((row) => row.node?.isPublished)
        .map((row) => String(row.node?.publication?.name || "").trim())
        .filter(Boolean);
      products.push({
        id: String(node.id).replace(/\D/g, ""),
        title: String(node.title || ""),
        productType: String(node.productType || ""),
        vendor: String(node.vendor || ""),
        status: String(node.status || ""),
        channels,
      });
    }
    if (!data.products?.pageInfo?.hasNextPage) break;
    cursor = data.products.pageInfo.endCursor || null;
    if (!cursor) break;
  }
  return products;
}

async function publicationNames(shop: string, accessToken: string): Promise<string[]> {
  const data = await shopifyGraphql<{
    publications?: { edges?: Array<{ node?: { name?: string } }> };
  }>(shop, accessToken, `{ publications(first: 50) { edges { node { name } } } }`);
  return (data.publications?.edges || []).map((edge) => String(edge.node?.name || "")).filter(Boolean);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const apply = process.argv.includes("--apply");
  if (process.argv.some((arg) => arg.toLowerCase().includes(PETPOSTEROUS_CATALOGUE_SHOP))) {
    throw new Error("Refused: the live Petposterous shop is not a target.");
  }
  const url = stagingDatabaseUrl();
  const client = new Client({
    connectionString: url,
    ssl: hostOf(url).includes("rlwy.net") ? { rejectUnauthorized: false } : false,
  });
  await client.connect();
  try {
    const found = await client.query(
      `SELECT shop_domain, access_token, scope, status
       FROM shopify_installations
       WHERE shop_domain = ANY($1::text[]) AND status = 'active'`,
      [STAGING_SHOPS],
    );
    const rows = found.rows as Array<{ shop_domain: string; access_token: string; scope: string | null }>;
    for (const shop of STAGING_SHOPS) {
      const row = rows.find((item) => item.shop_domain === shop);
      console.log(`\nshop ${shop}`);
      if (!row?.access_token) {
        console.log("no active installation");
        continue;
      }
      const scope = String(row.scope || "");
      console.log(`stored scope write_publications=${scope.includes("write_publications") ? "yes" : "no"} read_publications=${scope.includes("read_publications") ? "yes" : "no"}`);
      const names = await publicationNames(shop, row.access_token);
      const facebook = names.find((name) => isFacebookInstagramPublication(name));
      console.log(`publication Facebook & Instagram: ${facebook ? "yes" : "no"}`);
      console.log(`shop channels: ${names.join(", ") || "(none)"}`);
      const products = await listActiveProducts(shop, row.access_token);
      const missing = products.filter((product) => catalogueFacebookBackfillCandidate(product));
      console.log(`scanned ${products.length} active Petposterous products`);
      console.log(`already on Facebook & Instagram: ${products.length - missing.length}`);
      console.log("missing:");
      for (const product of missing) {
        console.log(`${product.title} | ${product.id} | ${product.productType || "(no product type)"} | ${product.channels.join(", ") || "(none)"}`);
      }
      console.log(`total missing: ${missing.length}`);
      if (!apply) continue;
      if (!facebook) {
        console.log("apply skipped: Facebook & Instagram is not a channel on this shop");
        continue;
      }
      for (let index = 0; index < missing.length; index += BATCH_SIZE) {
        const batch = missing.slice(index, index + BATCH_SIZE);
        for (const product of batch) {
          const result = await publishCatalogueFacebookInstagram(shop, row.access_token, product.id);
          console.log(`${result} | ${product.id} | ${product.title}`);
        }
        if (index + BATCH_SIZE < missing.length) await sleep(BATCH_DELAY_MS);
      }
    }
    if (!apply) console.log("\ndry run only: no channel was changed");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(redact(err));
  process.exit(1);
});
