/**
 * Pure Press-code rules. No database, so unit tests do not boot the app.
 * Spending is not called from generate yet.
 */
import { timingSafeEqual } from "crypto";

const PRESS_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9-]{3,39}$/;

export function normalizePressEmail(raw: string): string | null {
  const trimmed = String(raw || "").trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at !== trimmed.indexOf("@")) return null;
  let local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);
  if (!domain || domain.includes("@") || !domain.includes(".")) return null;
  if (domain === "googlemail.com") domain = "gmail.com";
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  if (!local || /\s/.test(local)) return null;
  const canonical = `${local}@${domain}`;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(canonical)) return null;
  return canonical;
}

export function parsePressCodeForSave(
  raw: unknown,
): { ok: true; code: string | null } | { ok: false; error: string } {
  if (raw == null || String(raw).trim() === "") return { ok: true, code: null };
  const code = String(raw).trim();
  if (!PRESS_CODE_RE.test(code)) {
    return { ok: false, error: "Press code must be 4–40 letters, numbers, or hyphens." };
  }
  return { ok: true, code };
}

/** Case-insensitive. Empty configured code never matches. */
export function pressCodesMatch(configured: string | null | undefined, submitted: string): boolean {
  const secret = String(configured || "").trim();
  const given = String(submitted || "").trim();
  if (!secret || !given) return false;
  const a = Buffer.from(secret.toUpperCase());
  const b = Buffer.from(given.toUpperCase());
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export type PressBalanceSpend = "daily_cap" | "free_design" | "press_balance" | "listing_cap";

/**
 * Free per-product designs are spent first. The balance is spent only once this
 * product's free allowance is used up. The daily cap is checked before either.
 */
export function pressBalanceSpendDecision(input: {
  dailyCount: number;
  dailyLimit: number;
  productCount: number;
  perListing: number;
  balanceRemaining: number;
}): PressBalanceSpend {
  if (input.dailyCount >= input.dailyLimit) return "daily_cap";
  if (input.productCount < input.perListing) return "free_design";
  if (input.balanceRemaining > 0) return "press_balance";
  return "listing_cap";
}
