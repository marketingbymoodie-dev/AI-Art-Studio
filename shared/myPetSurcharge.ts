/**
 * The "+" on the My Pet button is the amount checkout will add:
 * Shopify's rounded presentment price of the custom item, minus Shopify's
 * rounded presentment price of the catalogue variant.
 *
 * Shop currency (rate 1) is not converted, so the difference is the
 * configured surcharge exactly. A converted currency uses Shopify's own
 * market rate and rounds each full price UP to that currency's Markets
 * increment ("round up after conversion"). Rounding the $1 on its own, or
 * rounding to the nearest cent, does not match the cart.
 *
 * The theme copy in extensions/theme-extension/assets/appai-my-pet.js
 * mirrors this file.
 */

/** Shopify's "round up to the nearest {value}", in presentment minor units. EUR is 0.05 (Help Center: €8.81 → €8.85). */
const ROUND_UP_MINOR: Record<string, number> = {
  USD: 100,
  AUD: 100,
  CAD: 100,
  NZD: 100,
  GBP: 100,
  SGD: 100,
  HKD: 100,
  EUR: 5,
  CHF: 5,
  JPY: 100,
  KRW: 100,
  SEK: 100,
  NOK: 100,
  DKK: 50,
};

export function shopifyRoundUpIncrement(currency: string): number {
  const code = String(currency || "").trim().toUpperCase();
  return ROUND_UP_MINOR[code] ?? 100;
}

/** Round a presentment amount up to the next increment. An amount already on the increment stays. */
export function roundUpMinor(raw: number, increment: number): number {
  if (!(increment > 1) || !Number.isFinite(raw)) return Math.round(raw);
  const q = raw / increment;
  const nearest = Math.round(q);
  if (Math.abs(raw - nearest * increment) < 1e-4) return nearest * increment;
  return Math.ceil(q - 1e-8) * increment;
}

export function presentmentCents(shopCents: number, rate: number, incrementMinor = 1): number {
  const r = rate > 0 ? rate : 1;
  const raw = shopCents * r;
  if (Math.abs(r - 1) < 1e-9 || !(incrementMinor > 1)) return Math.round(raw);
  return roundUpMinor(raw, incrementMinor);
}

/**
 * Markets round-up step for a converted currency. Shop currency (rate 1) is
 * 1 minor unit — no round-up. A converted currency keeps the market step even
 * when the theme's variant price is still in cents: cent-rounding the $1 on
 * its own is what showed +A$1.54 while the cart added the rounded difference.
 */
export function inferRoundUpIncrement(
  _pairs: Array<{ shopCents: number; presentmentCents: number }>,
  rate: number,
  currency: string,
): number {
  const preferred = shopifyRoundUpIncrement(currency);
  const r = rate > 0 ? rate : 1;
  if (Math.abs(r - 1) < 1e-9) return 1;
  return preferred;
}

/**
 * Rounded custom presentment minus the catalogue presentment.
 * The catalogue figure is Shopify's own rounded price when the storefront
 * already has one sitting on the market increment. The custom figure is
 * (shop price + surcharge) converted and rounded up the same way. The $1
 * itself is never what gets rounded.
 */
export function myPetPlusCents(
  shopCents: number,
  surchargeShopCents: number,
  rate: number,
  incrementMinor = 1,
  cataloguePresentmentCents = 0,
): number {
  const extra = Math.round(surchargeShopCents || 0);
  const shop = Math.round(shopCents);
  if (extra <= 0 || shop <= 0) return 0;
  const roundedCustom = presentmentCents(shop + extra, rate, incrementMinor);
  const shown = Math.round(cataloguePresentmentCents || 0);
  const onIncrement = !(incrementMinor > 1) || (shown > 0 && shown % incrementMinor === 0);
  const roundedBase = shown > 0 && onIncrement ? shown : presentmentCents(shop, rate, incrementMinor);
  const diff = roundedCustom - roundedBase;
  return diff > 0 ? diff : 0;
}
