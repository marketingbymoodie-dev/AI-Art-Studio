/**
 * One Shopify discount code per creator, used as an affiliate marker.
 * The code is not the username: a random suffix stops coupon sites guessing it.
 */
import { randomBytes } from "crypto";
import { and, eq, isNull } from "drizzle-orm";
import { creators } from "@shared/schema";
import { db } from "./db";
import { adminGraphql, grantedScopes, shopToken } from "./checkout-guard";
import {
  CREATOR_AFFILIATE_CODE_DISCOUNT_RATE,
  affiliateDiscountShops,
  formatCreatorDiscountCode,
  normalizeDiscountCode,
  randomDiscountSuffix,
} from "./creator-affiliate";

const TAG = "[creator-discounts]";

export type CreatorDiscountRow = {
  id: string;
  username: string;
  discountCode: string | null;
  discountShopifyIds: Record<string, string> | null;
};

function shopifyIds(row: CreatorDiscountRow): Record<string, string> {
  const raw = row.discountShopifyIds;
  if (!raw || typeof raw !== "object") return {};
  return { ...raw };
}

async function codeTaken(code: string): Promise<boolean> {
  const [row] = await db
    .select({ id: creators.id })
    .from(creators)
    .where(eq(creators.discountCode, code))
    .limit(1);
  return !!row;
}

async function mintLocalCode(row: CreatorDiscountRow): Promise<string | null> {
  if (row.discountCode) return row.discountCode;
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = formatCreatorDiscountCode(row.username, randomDiscountSuffix(randomBytes(6)));
    if (!code || (await codeTaken(code))) continue;
    const updated = await db
      .update(creators)
      .set({ discountCode: code, updatedAt: new Date() })
      .where(and(eq(creators.id, row.id), isNull(creators.discountCode)))
      .returning({ discountCode: creators.discountCode });
    if (updated[0]?.discountCode) return updated[0].discountCode;
    const [fresh] = await db
      .select({ discountCode: creators.discountCode })
      .from(creators)
      .where(eq(creators.id, row.id))
      .limit(1);
    return fresh?.discountCode || null;
  }
  console.warn(`${TAG} could not mint a code for ${row.username}`);
  return null;
}

const CREATE_CODE = `
  mutation creatorDiscountCode($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const FIND_CODE = `
  query creatorDiscountByCode($code: String!) {
    codeDiscountNodeByCode(code: $code) { id }
  }
`;

async function createShopifyCode(shop: string, code: string, username: string): Promise<string | null> {
  let token: string;
  try {
    token = await shopToken(shop);
  } catch (e: any) {
    console.warn(`${TAG} no token for ${shop}: ${e?.message || e}`);
    return null;
  }
  const scopes = await grantedScopes(shop, token).catch(() => [] as string[]);
  if (!scopes.includes("write_discounts")) {
    console.warn(`${TAG} ${shop} has not granted write_discounts`);
    return null;
  }
  const data = await adminGraphql<{
    discountCodeBasicCreate?: {
      codeDiscountNode?: { id?: string } | null;
      userErrors?: { message?: string }[];
    };
  }>(shop, token, CREATE_CODE, {
    basicCodeDiscount: {
      title: `Creator ${username}`.slice(0, 120),
      code,
      startsAt: new Date().toISOString(),
      customerSelection: { all: true },
      customerGets: {
        value: { percentage: CREATOR_AFFILIATE_CODE_DISCOUNT_RATE },
        items: { all: true },
      },
      appliesOncePerCustomer: false,
    },
  });
  const created = data?.discountCodeBasicCreate;
  const errs = (created?.userErrors || []).map((e) => e.message || "").filter(Boolean);
  const id = created?.codeDiscountNode?.id || "";
  if (id && errs.length === 0) return id;
  const duplicate = errs.some((m) => /taken|unique|already/i.test(m));
  if (!duplicate && errs.length) {
    console.warn(`${TAG} create failed on ${shop} for ${code}: ${errs.join("; ")}`);
    return null;
  }
  const found = await adminGraphql<{ codeDiscountNodeByCode?: { id?: string } | null }>(
    shop,
    token,
    FIND_CODE,
    { code },
  );
  return found?.codeDiscountNodeByCode?.id || null;
}

async function syncCodeToShops(row: CreatorDiscountRow, code: string): Promise<Record<string, string>> {
  const ids = shopifyIds({ ...row, discountCode: code });
  const shops = affiliateDiscountShops();
  let changed = false;
  for (const shop of shops) {
    if (ids[shop]) continue;
    const gid = await createShopifyCode(shop, code, row.username);
    if (!gid) continue;
    ids[shop] = gid;
    changed = true;
  }
  if (changed) {
    await db
      .update(creators)
      .set({ discountShopifyIds: ids, updatedAt: new Date() })
      .where(eq(creators.id, row.id));
  }
  return ids;
}

/** Fill in a code and the Shopify discount for every creator that still needs one. */
export async function ensureCreatorDiscountCodes(
  rows: CreatorDiscountRow[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const row of rows) {
    try {
      const code = await mintLocalCode(row);
      out.set(row.id, code);
      if (code) await syncCodeToShops(row, code);
    } catch (e: any) {
      console.warn(`${TAG} ensure failed for ${row.username}: ${e?.message || e}`);
      out.set(row.id, row.discountCode);
    }
  }
  return out;
}

export async function lookupCreatorByDiscountCode(
  codes: string[],
): Promise<{ id: string; username: string } | null> {
  for (const raw of codes) {
    const code = normalizeDiscountCode(raw);
    if (!code) continue;
    const [row] = await db
      .select({ id: creators.id, username: creators.username })
      .from(creators)
      .where(eq(creators.discountCode, code))
      .limit(1);
    if (row) return row;
  }
  return null;
}
