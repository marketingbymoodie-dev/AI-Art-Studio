/**
 * Petposterous Press code.
 *
 * Redeeming credits a shop-wide balance (granted / spent) to one normalized
 * email and the device that redeemed. Spending that balance during generate
 * is not wired yet — pressBalanceSpendDecision documents the rule.
 * The code itself is never returned to the storefront.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import {
  myPetEmailCaptures,
  myPetPressBalances,
  myPetPressRedeemAttempts,
  myPetSettings,
} from "@shared/schema";
import { db } from "./db";
import { getMyPetSettings } from "./my-pet";
import { trackKlaviyoEvent } from "./klaviyo";
import { normalizePressEmail, pressCodesMatch } from "./my-pet-press-code-rules";

export {
  normalizePressEmail,
  parsePressCodeForSave,
  pressBalanceSpendDecision,
  pressCodesMatch,
} from "./my-pet-press-code-rules";

const ATTEMPTS_PER_IP_PER_HOUR = 10;
const REDEMPTIONS_PER_IP_PER_DAY = 5;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export async function getMyPetPressCode(shopDomain: string): Promise<string | null> {
  const [row] = await db
    .select({ pressCode: myPetSettings.pressCode })
    .from(myPetSettings)
    .where(eq(myPetSettings.shopDomain, shopDomain))
    .limit(1);
  const code = row?.pressCode?.trim() || "";
  return code || null;
}

export async function setMyPetPressCode(shopDomain: string, code: string | null): Promise<void> {
  await db
    .update(myPetSettings)
    .set({ pressCode: code, updatedAt: new Date() })
    .where(eq(myPetSettings.shopDomain, shopDomain));
}

export type PressRedemptionRow = {
  email: string;
  granted: number;
  spent: number;
  createdAt: string;
  klaviyoStatus: string;
  deviceKeyShort: string;
  contextProductId: string | null;
};

export async function listMyPetPressRedemptions(shopDomain: string): Promise<PressRedemptionRow[]> {
  const rows = await db
    .select({
      email: myPetPressBalances.emailNormalized,
      granted: myPetPressBalances.granted,
      spent: myPetPressBalances.spent,
      createdAt: myPetPressBalances.createdAt,
      klaviyoStatus: myPetPressBalances.klaviyoStatus,
      deviceKey: myPetPressBalances.deviceKey,
      contextProductId: myPetPressBalances.contextProductId,
    })
    .from(myPetPressBalances)
    .where(eq(myPetPressBalances.shopDomain, shopDomain))
    .orderBy(desc(myPetPressBalances.createdAt))
    .limit(50);
  return rows.map((row) => ({
    email: row.email,
    granted: row.granted,
    spent: row.spent,
    createdAt: row.createdAt.toISOString(),
    klaviyoStatus: row.klaviyoStatus,
    deviceKeyShort: row.deviceKey.slice(0, 8),
    contextProductId: row.contextProductId,
  }));
}

export type RedeemPressCodeResult =
  | { ok: true; granted: number; remaining: number }
  | { ok: false; status: number; error: string };

async function countAttemptsSince(shop: string, clientIp: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(myPetPressRedeemAttempts)
    .where(and(
      eq(myPetPressRedeemAttempts.shopDomain, shop),
      eq(myPetPressRedeemAttempts.clientIp, clientIp),
      gte(myPetPressRedeemAttempts.createdAt, since),
    ));
  return Number(row?.n) || 0;
}

async function countRedemptionsSince(shop: string, clientIp: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(myPetPressBalances)
    .where(and(
      eq(myPetPressBalances.shopDomain, shop),
      eq(myPetPressBalances.clientIp, clientIp),
      gte(myPetPressBalances.createdAt, since),
    ));
  return Number(row?.n) || 0;
}

async function hasPressConsent(shop: string, typedLower: string, canonical: string): Promise<boolean> {
  const [row] = await db
    .select({ id: myPetEmailCaptures.id })
    .from(myPetEmailCaptures)
    .where(and(
      eq(myPetEmailCaptures.shopDomain, shop),
      eq(myPetEmailCaptures.marketingConsent, true),
      sql`(
        lower(trim(${myPetEmailCaptures.email})) = ${typedLower}
        OR lower(trim(${myPetEmailCaptures.email})) = ${canonical}
        OR (
          split_part(lower(trim(${myPetEmailCaptures.email})), '@', 2) IN ('gmail.com', 'googlemail.com')
          AND replace(split_part(split_part(lower(trim(${myPetEmailCaptures.email})), '@', 1), '+', 1), '.', '') || '@gmail.com' = ${canonical}
        )
      )`,
    ))
    .limit(1);
  return !!row;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export async function redeemMyPetPressCode(args: {
  shop: string;
  email: string;
  code: string;
  deviceKey: string;
  clientIp: string;
  contextProductId?: string | null;
}): Promise<RedeemPressCodeResult> {
  const typedLower = String(args.email || "").trim().toLowerCase();
  const canonical = normalizePressEmail(typedLower);
  if (!canonical) return { ok: false, status: 400, error: "Enter the email you used to join the Press." };

  const attempts = await countAttemptsSince(args.shop, args.clientIp, new Date(Date.now() - HOUR_MS));
  if (attempts >= ATTEMPTS_PER_IP_PER_HOUR) {
    return { ok: false, status: 429, error: "Too many tries. Please wait an hour and try again." };
  }
  await db.insert(myPetPressRedeemAttempts).values({ shopDomain: args.shop, clientIp: args.clientIp });

  const configured = await getMyPetPressCode(args.shop);
  if (!configured) {
    return { ok: false, status: 400, error: "Codes are not available right now." };
  }
  if (!pressCodesMatch(configured, args.code)) {
    console.log(`[my-pet] press redeem rejected shop=${args.shop} reason=code`);
    return { ok: false, status: 400, error: "That code and email didn't match. Use the email you signed up with." };
  }

  const [existing] = await db
    .select({ id: myPetPressBalances.id })
    .from(myPetPressBalances)
    .where(and(eq(myPetPressBalances.shopDomain, args.shop), eq(myPetPressBalances.emailNormalized, canonical)))
    .limit(1);
  if (existing) {
    return { ok: false, status: 400, error: "This email has already unlocked extra designs." };
  }

  const consented = await hasPressConsent(args.shop, typedLower, canonical);
  if (!consented) {
    console.log(`[my-pet] press redeem rejected shop=${args.shop} reason=consent`);
    return { ok: false, status: 400, error: "Sign up to the Petposterous Press with this email first." };
  }

  const redeemedToday = await countRedemptionsSince(args.shop, args.clientIp, new Date(Date.now() - DAY_MS));
  if (redeemedToday >= REDEMPTIONS_PER_IP_PER_DAY) {
    return { ok: false, status: 429, error: "Too many codes have been used from this network today." };
  }

  const settings = await getMyPetSettings(args.shop);
  const granted = settings.caps.emailBonus;
  if (!Number.isFinite(granted) || granted <= 0) {
    return { ok: false, status: 400, error: "No extra designs are configured right now." };
  }

  let balanceId: string;
  try {
    const [inserted] = await db
      .insert(myPetPressBalances)
      .values({
        shopDomain: args.shop,
        emailNormalized: canonical,
        deviceKey: args.deviceKey,
        granted,
        spent: 0,
        clientIp: args.clientIp,
        contextProductId: args.contextProductId?.trim() || null,
        klaviyoStatus: "pending",
      })
      .returning({ id: myPetPressBalances.id });
    if (!inserted) return { ok: false, status: 400, error: "This email has already unlocked extra designs." };
    balanceId = inserted.id;
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { ok: false, status: 400, error: "This email has already unlocked extra designs." };
    }
    throw err;
  }

  const klaviyoStatus = await trackKlaviyoEvent({
    metric: "Pet Press Code Redeemed",
    email: typedLower,
    uniqueId: `press-redeem:${args.shop}:${canonical}`,
    properties: {
      shop_domain: args.shop,
      designs_granted: granted,
      normalized_email: canonical,
      ...(args.contextProductId?.trim() ? { shopify_product_id: args.contextProductId.trim() } : {}),
    },
  });
  await db
    .update(myPetPressBalances)
    .set({ klaviyoStatus })
    .where(eq(myPetPressBalances.id, balanceId));

  console.log(`[my-pet] press redeem shop=${args.shop} granted=${granted} klaviyo=${klaviyoStatus}`);
  return { ok: true, granted, remaining: granted };
}
