/**
 * Add Facebook & Instagram to Design Studio listings that are already on Online Store.
 *
 * Dry run is the default and changes nothing. --apply adds that one channel.
 * --undo removes it only from products this script added it to.
 * Without --shop, the two staging shops are the only targets.
 * The live shop needs --confirm-production, including a dry run.
 *
 *   npx tsx scripts/catalogue-facebook-channel.ts
 *   npx tsx scripts/catalogue-facebook-channel.ts --shop h7epay-gh.myshopify.com --confirm-production
 *   npx tsx scripts/catalogue-facebook-channel.ts --shop h7epay-gh.myshopify.com --confirm-production --apply --only <handle>
 *   npx tsx scripts/catalogue-facebook-channel.ts --shop h7epay-gh.myshopify.com --confirm-production --undo
 *
 * DATABASE_URL is the database for the shop. A live-shop run is allowed only
 * when that host is hayabusa.proxy.rlwy.net and --confirm-production is set.
 * The URL is never printed.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  PETPOSTEROUS_CATALOGUE_SHOP,
  PETSTAGE_CATALOGUE_SHOP,
  STAGING_CATALOGUE_SHOP,
  catalogueShopDomain,
} from "@shared/operatorCatalogue";
import {
  isFacebookInstagramPublication,
  isOnlineStorePublication,
} from "../server/shopify-publications";
import { paceVendor, shopifyGraphqlErrors, shopifyThrottled, vendorRetryDelayMs } from "../server/vendor-backoff";

const SHOPIFY_API = "2025-10";
export const FACEBOOK_CHANNEL_BATCH_SIZE = 5;
export const DEFAULT_BATCH_PAUSE_MS = 2_000;
const STAGING_SHOPS = [STAGING_CATALOGUE_SHOP, PETSTAGE_CATALOGUE_SHOP];

export const ADD_CHANNEL_MUTATION = `mutation publishablePublish($id: ID!, $input: [PublicationInput!]!) {
  publishablePublish(id: $id, input: $input) {
    userErrors { message }
  }
}`;

export const REMOVE_CHANNEL_MUTATION = `mutation publishableUnpublish($id: ID!, $input: [PublicationInput!]!) {
  publishableUnpublish(id: $id, input: $input) {
    userErrors { message }
  }
}`;

const PRODUCTS_QUERY = `query($cursor: String) {
  products(first: 50, after: $cursor, query: "vendor:\\"Petposterous\\" status:active") {
    pageInfo { hasNextPage endCursor }
    edges {
      node {
        id
        title
        handle
        productType
        vendor
        status
        resourcePublications(first: 50) {
          edges { node { isPublished publication { name } } }
        }
      }
    }
  }
}`;

const PUBLICATIONS_QUERY = `{ publications(first: 50) { edges { node { id name } } } }`;

export class FacebookChannelStopped extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FacebookChannelStopped";
  }
}

export type Mode = "dry-run" | "apply" | "undo";

export type CliArgs = {
  shop: string | null;
  mode: Mode;
  confirmProduction: boolean;
  limit: number | null;
  only: string | null;
  undoFile: string | null;
  batchPauseMs: number;
};

export type ChannelProduct = {
  id: string;
  handle: string;
  title: string;
  productType: string;
  vendor: string;
  status: string;
  channels: string[];
};

export type PublicationNode = { id: string; name: string };

export type UndoEntry = {
  productId: string;
  handle: string;
  title: string;
  channels: string[];
};

export type UndoFile = {
  shop: string;
  products: Record<string, UndoEntry>;
};

export type ChannelPlan = "add" | "both" | "other";

export type FacebookChannelDeps = {
  loadProducts: () => Promise<ChannelProduct[]>;
  loadPublications: () => Promise<PublicationNode[]>;
  graphql: (query: string, variables: Record<string, unknown>) => Promise<unknown>;
  readUndo: () => Promise<UndoFile>;
  writeUndo: (file: UndoFile) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  warn: (line: string) => void;
};

export type RunReport = {
  checked: number;
  alreadyBoth: number;
  wouldAdd: number;
  added: number;
  removed: number;
  lines: string[];
};

type GraphqlResponse = {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<{ data?: unknown; errors?: unknown }>;
};

export function parseFacebookChannelArgs(argv: string[]): CliArgs {
  let shop = "";
  let mode: Mode = "dry-run";
  let confirmProduction = false;
  let limit: number | null = null;
  let only: string | null = null;
  let undoFile = "";
  let batchPauseMs = DEFAULT_BATCH_PAUSE_MS;
  let sawApply = false;
  let sawUndo = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value.`);
      return value;
    };
    if (arg === "--apply") {
      sawApply = true;
      mode = "apply";
    } else if (arg === "--undo") {
      sawUndo = true;
      mode = "undo";
    } else if (arg === "--dry-run") mode = "dry-run";
    else if (arg === "--confirm-production") confirmProduction = true;
    else if (arg === "--shop") shop = next();
    else if (arg === "--only") only = next();
    else if (arg === "--limit") limit = Number(next());
    else if (arg === "--undo-file") undoFile = next();
    else if (arg === "--batch-pause-ms") batchPauseMs = Number(next());
    else throw new Error(`Unknown argument ${arg}.`);
  }
  if (sawApply && sawUndo) throw new Error("Pass only one of --apply or --undo.");
  if (limit != null && (!Number.isInteger(limit) || limit < 1)) throw new Error("--limit must be a positive integer.");
  if (!Number.isFinite(batchPauseMs) || batchPauseMs < 0) throw new Error("--batch-pause-ms must be zero or more.");
  const domain = shop ? catalogueShopDomain(shop) : null;
  if (shop && !domain) throw new Error("Pass --shop {handle}.myshopify.com.");
  assertLiveShopAllowed(domain, confirmProduction);
  return {
    shop: domain,
    mode,
    confirmProduction,
    limit,
    only,
    undoFile: undoFile || null,
    batchPauseMs,
  };
}

export function defaultUndoPath(shop: string): string {
  return path.join("tmp", "facebook-channel-undo", `${shop}.json`);
}

export function targetShops(shop: string | null): string[] {
  return shop ? [shop] : [...STAGING_SHOPS];
}

/** The live shop is refused unless --confirm-production was passed. */
export function assertLiveShopAllowed(shop: string | null, confirmProduction: boolean): void {
  if (!shop) return;
  const domain = catalogueShopDomain(shop);
  if (domain === PETPOSTEROUS_CATALOGUE_SHOP && !confirmProduction) {
    throw new Error(`Refusing ${domain} without --confirm-production.`);
  }
}

/** Public proxy host for the production Postgres service. */
export const PRODUCTION_DATABASE_HOST = "hayabusa.proxy.rlwy.net";

/**
 * Returns the database host. A live-shop run (--confirm-production) is allowed
 * only for the production public host. Staging stays on its own database.
 * The connection string is not included in errors.
 */
export function assertDatabaseHost(connectionString: string, confirmProduction: boolean): string {
  if (!connectionString) throw new Error("DATABASE_URL is missing.");
  let host = "";
  try {
    host = new URL(connectionString).hostname.toLowerCase();
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  if (confirmProduction) {
    if (host !== PRODUCTION_DATABASE_HOST) {
      throw new Error("Refused: a live-shop run needs the production database.");
    }
    return host;
  }
  if (host === PRODUCTION_DATABASE_HOST || host.includes("switchyard")) {
    throw new Error("Refused: the production database needs --confirm-production.");
  }
  if (!host.includes("altaria")) {
    throw new Error("Refused: the database host is not the staging database.");
  }
  return host;
}

export function channelPlan(product: ChannelProduct): ChannelPlan {
  if (product.vendor.trim().toLowerCase() !== "petposterous") return "other";
  if (product.status.trim().toUpperCase() !== "ACTIVE") return "other";
  const online = product.channels.some((name) => isOnlineStorePublication(name));
  const facebook = product.channels.some((name) => isFacebookInstagramPublication(name));
  if (online && facebook) return "both";
  if (online) return "add";
  return "other";
}

function normalTitle(value: string): string {
  return value.trim().toLowerCase().replace(/[’‘]/g, "'");
}

export function namedMissingLines(products: readonly ChannelProduct[]): string[] {
  const missing = products.filter((product) => channelPlan(product) === "add");
  const lines: string[] = [];
  const own = missing.filter((product) => normalTitle(product.title) === "you don't own me t-shirt");
  if (own.length) {
    lines.push(`named: You Don't Own Me T-Shirt is missing Facebook & Instagram (${own.map((product) => product.handle).join(", ")})`);
  }
  const dogs = missing.filter((product) => normalTitle(product.title).includes("must love dogs"));
  if (dogs.length) {
    lines.push(`named: ${dogs.length} Must Love Dogs listing${dogs.length === 1 ? "" : "s"} ${dogs.length === 1 ? "is" : "are"} missing Facebook & Instagram (${dogs.map((product) => product.handle).join(", ")})`);
  }
  return lines;
}

export function matchesOnly(product: { id?: string; productId?: string; handle: string }, only: string | null): boolean {
  if (!only) return true;
  const want = only.trim().toLowerCase();
  if (product.handle.trim().toLowerCase() === want) return true;
  const wantedId = want.replace(/\D/g, "");
  const productId = String(product.id || product.productId || "").replace(/\D/g, "");
  return wantedId.length > 0 && wantedId === productId;
}

function numericId(id: string): string {
  return id.replace(/\D/g, "");
}

function emptyUndo(shop: string): UndoFile {
  return { shop, products: {} };
}

function productLine(product: ChannelProduct): string {
  const type = product.productType.trim() || "(no product type)";
  const channels = product.channels.join(", ") || "(none)";
  return `${product.handle} | ${product.title} | ${type} | ${channels}`;
}

function userErrors(payload: unknown, field: "publishablePublish" | "publishableUnpublish"): string[] {
  const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const result = body[field];
  if (!result || typeof result !== "object") return [`Shopify returned no ${field} payload.`];
  return ((result as { userErrors?: Array<{ message?: string }> }).userErrors || [])
    .map((error) => error.message || "")
    .filter(Boolean);
}

function facebookPublication(publications: readonly PublicationNode[]): PublicationNode | null {
  return publications.find((publication) => isFacebookInstagramPublication(publication.name)) || null;
}

export async function runFacebookChannelBackfill(args: CliArgs, shop: string, deps: FacebookChannelDeps): Promise<RunReport> {
  assertLiveShopAllowed(shop, args.confirmProduction);
  const report: RunReport = { checked: 0, alreadyBoth: 0, wouldAdd: 0, added: 0, removed: 0, lines: [] };
  const say = (line: string) => {
    report.lines.push(line);
    deps.log(line);
  };

  if (args.mode === "undo") {
    const [publications, undo] = await Promise.all([deps.loadPublications(), deps.readUndo()]);
    const facebook = facebookPublication(publications);
    const entries = Object.values(undo.products).filter((entry) => matchesOnly(entry, args.only));
    const batch = args.limit == null ? entries : entries.slice(0, args.limit);
    if (!facebook) {
      for (const entry of batch) {
        deps.warn(`SKIP ${entry.handle} | ${entry.title} | Facebook & Instagram publication is missing on ${shop}`);
      }
      if (batch.length) {
        throw new FacebookChannelStopped(`Facebook & Instagram publication is missing on ${shop}. Stopped. No channel was removed.`);
      }
      say("removed: 0");
      return report;
    }
    let written = 0;
    for (const entry of batch) {
      const payload = await deps.graphql(REMOVE_CHANNEL_MUTATION, {
        id: `gid://shopify/Product/${numericId(entry.productId)}`,
        input: [{ publicationId: facebook.id }],
      });
      const errors = userErrors(payload, "publishableUnpublish").filter((message) => !/already|not published/i.test(message));
      if (errors.length) {
        deps.warn(`UNDO FAIL ${entry.handle} | ${errors.join("; ")}`);
        throw new FacebookChannelStopped(errors.join("; "));
      }
      report.removed += 1;
      written += 1;
      say(`UNDO OK ${entry.handle} | ${entry.title} | removed Facebook & Instagram`);
      if (written % FACEBOOK_CHANNEL_BATCH_SIZE === 0 && written < batch.length) await deps.sleep(args.batchPauseMs);
    }
    say(`removed: ${report.removed}`);
    return report;
  }

  const products = await deps.loadProducts();
  report.checked = products.length;
  const adding = products.filter((product) => channelPlan(product) === "add" && matchesOnly(product, args.only));
  const both = products.filter((product) => channelPlan(product) === "both");
  report.alreadyBoth = both.length;
  report.wouldAdd = adding.length;
  for (const product of adding) say(productLine(product));
  for (const line of namedMissingLines(products.filter((product) => matchesOnly(product, args.only)))) say(line);
  say(`total products checked: ${report.checked}`);
  say(`already on both channels: ${report.alreadyBoth}`);
  say(`would add: ${report.wouldAdd}`);
  if (args.mode === "dry-run") {
    say("dry run only: no channel was changed");
    return report;
  }

  const publications = await deps.loadPublications();
  const facebook = facebookPublication(publications);
  const batch = args.limit == null ? adding : adding.slice(0, args.limit);
  if (!facebook) {
    for (const product of batch) {
      deps.warn(`SKIP ${product.handle} | ${product.title} | Facebook & Instagram publication is missing on ${shop}`);
    }
    if (batch.length) {
      throw new FacebookChannelStopped(`Facebook & Instagram publication is missing on ${shop}. Stopped. No channel was added.`);
    }
    say("added: 0");
    return report;
  }

  let undo = await deps.readUndo();
  if (undo.shop && undo.shop !== shop) undo = emptyUndo(shop);
  let written = 0;
  let failures = 0;
  for (const product of batch) {
    const key = numericId(product.id);
    if (!undo.products[key]) {
      undo = {
        shop,
        products: {
          ...undo.products,
          [key]: {
            productId: key,
            handle: product.handle,
            title: product.title,
            channels: [...product.channels],
          },
        },
      };
      await deps.writeUndo(undo);
    }
    const payload = await deps.graphql(ADD_CHANNEL_MUTATION, {
      id: `gid://shopify/Product/${key}`,
      input: [{ publicationId: facebook.id }],
    });
    const errors = userErrors(payload, "publishablePublish").filter((message) => !/already/i.test(message));
    if (errors.length) {
      failures += 1;
      deps.warn(`SKIP ${product.handle} | ${product.title} | ${errors.join("; ")}`);
      continue;
    }
    report.added += 1;
    written += 1;
    say(`OK ${product.handle} | ${product.title} | added Facebook & Instagram`);
    if (written % FACEBOOK_CHANNEL_BATCH_SIZE === 0 && written < batch.length) await deps.sleep(args.batchPauseMs);
  }
  if (batch.length && failures === batch.length) {
    throw new FacebookChannelStopped(`Facebook & Instagram was not added to any selected product on ${shop}. Stopped.`);
  }
  say(`added: ${report.added}`);
  return report;
}

export async function adminGraphql(input: {
  shop: string;
  token: string;
  query: string;
  variables: Record<string, unknown>;
  fetchImpl?: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<GraphqlResponse>;
  sleep?: (ms: number) => Promise<void>;
  pace?: () => Promise<void>;
}): Promise<unknown> {
  const fetchImpl = input.fetchImpl || ((url, init) => fetch(url, init) as Promise<GraphqlResponse>);
  const sleep = input.sleep || ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const pace = input.pace || (() => paceVendor("shopify"));
  const url = `https://${input.shop}/admin/api/${SHOPIFY_API}/graphql.json`;
  for (let attempt = 0; ; attempt++) {
    await pace();
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": input.token },
      body: JSON.stringify({ query: input.query, variables: input.variables }),
    });
    const json = await res.json().catch(() => ({})) as { data?: unknown; errors?: unknown };
    const throttled = shopifyThrottled(json);
    const delay = vendorRetryDelayMs(throttled ? 429 : res.status, res.headers.get("retry-after"), attempt, throttled);
    if (delay != null) {
      await sleep(delay);
      continue;
    }
    const errors = shopifyGraphqlErrors(json);
    if (!res.ok || errors.length) {
      const message = errors.map((error) => error.message).filter(Boolean).join("; ");
      throw new Error(message || `Shopify HTTP ${res.status}`);
    }
    return json.data;
  }
}

function channelsOf(node: {
  resourcePublications?: { edges?: Array<{ node?: { isPublished?: boolean; publication?: { name?: string | null } | null } | null }> };
}): string[] {
  return (node.resourcePublications?.edges || [])
    .filter((row) => row.node?.isPublished)
    .map((row) => String(row.node?.publication?.name || "").trim())
    .filter(Boolean);
}

async function loadShopProducts(graphql: FacebookChannelDeps["graphql"]): Promise<ChannelProduct[]> {
  const products: ChannelProduct[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 40; page++) {
    const data = await graphql(PRODUCTS_QUERY, { cursor }) as {
      products?: {
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
        edges?: Array<{ node?: {
          id?: string;
          title?: string;
          handle?: string;
          productType?: string;
          vendor?: string;
          status?: string;
          resourcePublications?: {
            edges?: Array<{ node?: { isPublished?: boolean; publication?: { name?: string | null } | null } | null }>;
          };
        } }>;
      };
    };
    const connection = data?.products;
    for (const edge of connection?.edges || []) {
      const node = edge.node;
      if (!node?.id) continue;
      products.push({
        id: String(node.id),
        handle: String(node.handle || ""),
        title: String(node.title || ""),
        productType: String(node.productType || ""),
        vendor: String(node.vendor || ""),
        status: String(node.status || ""),
        channels: channelsOf(node),
      });
    }
    if (!connection?.pageInfo?.hasNextPage) return products;
    cursor = connection.pageInfo.endCursor || null;
    if (!cursor) throw new Error("Shopify product list did not finish. Refusing to change a partial catalogue.");
  }
  throw new Error("Shopify product list did not finish. Refusing to change a partial catalogue.");
}

async function loadShopPublications(graphql: FacebookChannelDeps["graphql"]): Promise<PublicationNode[]> {
  const data = await graphql(PUBLICATIONS_QUERY, {}) as {
    publications?: { edges?: Array<{ node?: { id?: string; name?: string } }> };
  };
  return (data.publications?.edges || [])
    .map((edge) => ({ id: String(edge.node?.id || ""), name: String(edge.node?.name || "") }))
    .filter((publication) => publication.id);
}

async function loadShopToken(pool: pg.Pool, shop: string): Promise<string> {
  const result = await pool.query<{ access_token: string }>(
    `SELECT access_token FROM shopify_installations
     WHERE lower(shop_domain) = lower($1) AND status = 'active'
     LIMIT 1`,
    [shop],
  );
  const token = result.rows[0]?.access_token || "";
  if (!token) throw new Error(`No active Shopify token is stored for ${shop}.`);
  return token;
}

async function readUndoFile(filePath: string, shop: string): Promise<UndoFile> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as UndoFile;
    return parsed?.products ? parsed : emptyUndo(shop);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyUndo(shop);
    throw err;
  }
}

async function writeUndoFile(filePath: string, file: UndoFile): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(file, null, 2));
  await fs.rename(temporary, filePath);
}

function redact(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database]").slice(0, 240);
}

async function main(): Promise<void> {
  const args = parseFacebookChannelArgs(process.argv.slice(2));
  const connectionString = process.env.DATABASE_URL || "";
  const host = assertDatabaseHost(connectionString, args.confirmProduction);
  console.log(`database host ${host}`);
  const pool = new pg.Pool({
    connectionString,
    ssl: connectionString.includes("rlwy.net") ? { rejectUnauthorized: false } : false,
  });
  try {
    for (const shop of targetShops(args.shop)) {
      assertLiveShopAllowed(shop, args.confirmProduction);
      console.log(`\nshop ${shop}`);
      const token = await loadShopToken(pool, shop);
      const graphql = (query: string, variables: Record<string, unknown>) => adminGraphql({ shop, token, query, variables });
      const undoFile = args.undoFile || defaultUndoPath(shop);
      await runFacebookChannelBackfill({ ...args, undoFile }, shop, {
        loadProducts: () => loadShopProducts(graphql),
        loadPublications: () => loadShopPublications(graphql),
        graphql,
        readUndo: () => readUndoFile(undoFile, shop),
        writeUndo: (file) => writeUndoFile(undoFile, file),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        log: (line) => console.log(line),
        warn: (line) => console.warn(line),
      });
    }
  } finally {
    await pool.end();
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectRun()) {
  main().catch((err) => {
    console.error(redact(err));
    process.exitCode = 1;
  });
}
