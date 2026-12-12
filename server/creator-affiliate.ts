/**
 * Petposterous affiliate attribution. A shopper who lands on the real
 * Petposterous store with ?ref=<creator username> is stored on the order as
 * a cart attribute, which Shopify copies to note_attributes.
 */
import { normalizeCreatorUsername } from "@shared/creatorMarketplace";

export const PETPOSTEROUS_AFFILIATE_SHOP = "h7epay-gh.myshopify.com";
/** Staging demo store. Same referral path, so a Pet Stage test order can be credited. */
export const PETSTAGE_AFFILIATE_SHOP = "petstage.myshopify.com";

/** Cart attribute / order note attribute. Hidden from the checkout summary. */
export const CREATOR_REF_ATTRIBUTE = "_creator_username";

export function normalizeAffiliateShop(shop: string | null | undefined): string {
  return String(shop || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");
}

export function isPetposterousAffiliateShop(shop: string | null | undefined): boolean {
  const s = normalizeAffiliateShop(shop);
  return (
    s === PETPOSTEROUS_AFFILIATE_SHOP ||
    s === "h7epay-gh" ||
    s === PETSTAGE_AFFILIATE_SHOP ||
    s === "petstage"
  );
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
