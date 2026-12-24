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
  CREATOR_AFFILIATE_WINDOW_DAYS?: string;
};

/** Cart attribute / order note attribute. Hidden from the checkout summary. */
export const CREATOR_REF_ATTRIBUTE = "_creator_username";
/** organic | ad. Set from ?ref=&ch=ad. Hidden from the checkout summary. */
export const CREATOR_CHANNEL_ATTRIBUTE = "_creator_channel";
/** Unix seconds when the referral cookie was set. */
export const CREATOR_REF_AT_ATTRIBUTE = "_creator_ref_at";

export const CREATOR_AFFILIATE_WINDOW_DAYS_ENV = "CREATOR_AFFILIATE_WINDOW_DAYS";
export const CREATOR_AFFILIATE_WINDOW_DAYS_DEFAULT = 60;

export type AffiliateChannel = "organic" | "ad";

export function creatorAffiliateWindowDays(env: AffiliateShopEnv = process.env): number {
  const raw = Number(env.CREATOR_AFFILIATE_WINDOW_DAYS);
  if (!Number.isFinite(raw) || raw < 1) return CREATOR_AFFILIATE_WINDOW_DAYS_DEFAULT;
  return Math.min(365, Math.round(raw));
}

/**
 * A missing timestamp is a Phase 1 cart and still attributes.
 * A present timestamp attributes only inside the window.
 */
export function affiliateRefStillOpen(
  refAtSec: number | null | undefined,
  nowMs = Date.now(),
  windowDays = creatorAffiliateWindowDays(),
): boolean {
  if (refAtSec == null || !Number.isFinite(refAtSec) || refAtSec <= 0) return true;
  const ageMs = nowMs - refAtSec * 1000;
  if (ageMs < -5 * 60 * 1000) return false;
  return ageMs <= windowDays * 24 * 60 * 60 * 1000;
}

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

/**
 * Shops where this process may create Shopify discount codes.
 * Staging creates them only on CREATOR_AFFILIATE_TEST_SHOPS, so a staging
 * boot cannot mint codes on the live Petposterous store. Production would
 * mint them on the real shop; this build is not deployed there.
 */
export function affiliateDiscountShops(env: AffiliateShopEnv = process.env): string[] {
  const name = String(env.RAILWAY_ENVIRONMENT_NAME || "").trim().toLowerCase();
  const production =
    name === "production" ||
    (!name && String(env.NODE_ENV || "").trim().toLowerCase() === "production");
  if (production) return [PETPOSTEROUS_AFFILIATE_SHOP];
  return creatorAffiliateTestShops(env);
}

/** 10% off, so the code is a real checkout discount and shows on the order. */
export const CREATOR_AFFILIATE_CODE_DISCOUNT_RATE = 0.1;

export function normalizeDiscountCode(raw: unknown): string {
  const s = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");
  if (s.length < 4 || s.length > 64) return "";
  return s;
}

/** Codes the customer actually entered. Automatic discount titles are ignored. */
export function discountCodesFromOrder(order: any): string[] {
  const found: string[] = [];
  const push = (raw: unknown) => {
    const code = normalizeDiscountCode(raw);
    if (code && !found.includes(code)) found.push(code);
  };
  for (const list of [order?.discount_codes, order?.discountCodes]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) push(typeof item === "string" ? item : item?.code);
  }
  for (const list of [order?.discount_applications, order?.discountApplications]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) push(item?.code);
  }
  return found;
}

export function creatorRefAtFromNoteAttributes(order: any): number | null {
  for (const list of attributeLists(order)) {
    for (const attr of list) {
      const name = String(attr?.name || attr?.key || "").trim();
      if (name !== CREATOR_REF_AT_ATTRIBUTE) continue;
      const n = Number(attr?.value);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

export function creatorChannelFromNoteAttributes(order: any): AffiliateChannel {
  for (const list of attributeLists(order)) {
    for (const attr of list) {
      const name = String(attr?.name || attr?.key || "").trim();
      if (name !== CREATOR_CHANNEL_ATTRIBUTE) continue;
      if (String(attr?.value ?? "").trim().toLowerCase() === "ad") return "ad";
    }
  }
  return "organic";
}

/**
 * Ad applies to a link click, and to a discount code only when that same
 * creator's ad link is still on the order. A code with no ad click is organic.
 */
export function channelForAffiliateCredit(params: {
  source: "code" | "link";
  noteChannel: AffiliateChannel;
  noteUsername: string | null;
  creditedUsername: string | null;
}): AffiliateChannel {
  if (params.noteChannel !== "ad") return "organic";
  if (params.source === "link") return "ad";
  const note = params.noteUsername ? normalizeCreatorUsername(params.noteUsername) : "";
  const credited = params.creditedUsername
    ? normalizeCreatorUsername(params.creditedUsername)
    : "";
  if (note && credited && note === credited) return "ad";
  return "organic";
}

/** Null ad rate means "use the organic rate", so nothing changes until it is set. */
export function creatorSharePctForChannel(
  channel: AffiliateChannel,
  organicPct: number,
  adPct: number | null | undefined,
): number {
  const organic = Math.min(100, Math.max(0, Math.round(Number(organicPct) || 0)));
  if (channel !== "ad" || adPct == null || !Number.isFinite(Number(adPct))) return organic;
  return Math.min(100, Math.max(0, Math.round(Number(adPct))));
}

/** A mapped discount code beats the referral cookie. A line creator still wins later. */
export function affiliateCreatorFromSignals<T>(
  codeCreator: T | null,
  noteCreator: T | null,
): { creator: T; source: "code" | "link" } | null {
  if (codeCreator) return { creator: codeCreator, source: "code" };
  if (noteCreator) return { creator: noteCreator, source: "link" };
  return null;
}

const CODE_SUFFIX_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function formatCreatorDiscountCode(username: string, suffix: string): string {
  const base = String(username || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 20);
  const tail = String(suffix || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (!base || tail.length < 4) return "";
  return normalizeDiscountCode(`${base}-${tail}`);
}

export function randomDiscountSuffix(bytes = new Uint8Array(6)): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += CODE_SUFFIX_ALPHABET[bytes[i] % CODE_SUFFIX_ALPHABET.length];
  }
  return out;
}

export type AffiliateReferralHint = {
  username: string;
  channel: AffiliateChannel;
  refAtSec: number | null;
};

/**
 * Referral the storefront client read from its own cookie.
 * The app proxy does not forward that cookie to the app server.
 */
export function affiliateReferralFromClient(body: unknown): AffiliateReferralHint | null {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const username = normalizeCreatorUsername(String(record.affiliateRef || ""));
  if (!username) return null;
  const refAt = Number(record.affiliateRefAt);
  return {
    username,
    channel: record.affiliateChannel === "ad" ? "ad" : "organic",
    refAtSec: Number.isFinite(refAt) && refAt > 0 ? Math.round(refAt) : null,
  };
}
