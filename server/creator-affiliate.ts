/**
 * Petposterous affiliate attribution. A shopper who lands on the real
 * Petposterous store with ?ref=<creator username> is stored on the order as
 * a cart attribute, which Shopify copies to note_attributes.
 */
import { normalizeCreatorUsername } from "@shared/creatorMarketplace";

export const PETPOSTEROUS_AFFILIATE_SHOP = "h7epay-gh.myshopify.com";
/** Pet Stage. Credited only when listed in CREATOR_AFFILIATE_TEST_SHOPS, and never on production. */
export const PETSTAGE_AFFILIATE_SHOP = "petstage.myshopify.com";
export const CREATOR_AFFILIATE_TEST_SHOPS_ENV = "CREATOR_AFFILIATE_TEST_SHOPS";

export type AffiliateShopEnv = {
  NODE_ENV?: string;
  RAILWAY_ENVIRONMENT_NAME?: string;
  CREATOR_AFFILIATE_TEST_SHOPS?: string;
};

/** Cart attribute / order note attribute. Hidden from the checkout summary. */
export const CREATOR_REF_ATTRIBUTE = "_creator_username";

export function normalizeAffiliateShop(shop: string | null | undefined): string {
  return String(shop || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");
}

function affiliateShopKey(shop: string | null | undefined): string {
  const s = normalizeAffiliateShop(shop);
  if (!s) return "";
  if (s.endsWith(".myshopify.com")) return s;
  if (!s.includes(".")) return `${s}.myshopify.com`;
  return s;
}

/** Production ignores this list. An empty list credits only the real Petposterous shop. */
export function creatorAffiliateTestShops(env: AffiliateShopEnv = process.env): string[] {
  const name = String(env.RAILWAY_ENVIRONMENT_NAME || "").trim().toLowerCase();
  if (name === "production") return [];
  if (!name && String(env.NODE_ENV || "").trim().toLowerCase() === "production") return [];
  const out: string[] = [];
  for (const part of String(env.CREATOR_AFFILIATE_TEST_SHOPS || "").split(",")) {
    const key = affiliateShopKey(part);
    if (!key || out.includes(key)) continue;
    out.push(key);
  }
  return out;
}

export function isPetposterousAffiliateShop(
  shop: string | null | undefined,
  env: AffiliateShopEnv = process.env,
): boolean {
  const key = affiliateShopKey(shop);
  if (!key) return false;
  if (key === PETPOSTEROUS_AFFILIATE_SHOP) return true;
  return creatorAffiliateTestShops(env).includes(key);
}

type NoteAttr = { name?: unknown; key?: unknown; value?: unknown };

function attributeLists(order: any): NoteAttr[][] {
  const lists = [order?.note_attributes, order?.noteAttributes];
  return lists.filter((list) => Array.isArray(list));
}

/** Username from the paid order's note attributes. Line properties stay separate. */
export function creatorUsernameFromNoteAttributes(order: any): string | null {
  for (const list of attributeLists(order)) {
    for (const attr of list) {
      const name = String(attr?.name || attr?.key || "").trim();
      if (name !== CREATOR_REF_ATTRIBUTE && name !== "ref") continue;
      const username = normalizeCreatorUsername(String(attr?.value ?? ""));
      if (username) return username;
    }
  }
  return null;
}

/** A line that already names a creator keeps that creator. The order ref fills the rest. */
export function creatorForAffiliateLine<T>(lineCreator: T | null, orderCreator: T | null): T | null {
  return lineCreator || orderCreator;
}
