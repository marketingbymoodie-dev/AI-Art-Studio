/**
 * My Pet generation fee, in major units of the presentment currency.
 *
 * The stored surcharge is shop-currency cents (100 = 1.00), the same unit
 * the shirt used to add. Presentment rounding uses that currency's decimal
 * places — 0.05 of the major unit when the currency has a minor unit, and
 * the next whole unit when it has none. Shopify's CurrencyCode enum does
 * not carry an exponent; the exponent is the ISO 4217 scale Shopify money
 * uses, read from Intl, and replaced when a price-list error names another.
 */

export function currencyDecimalPlaces(currency: string): number {
  const code = String(currency || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return 2;
  try {
    const digits = new Intl.NumberFormat("en", {
      style: "currency",
      currency: code,
    }).resolvedOptions().maximumFractionDigits;
    return Number.isFinite(digits) && digits >= 0 ? digits : 2;
  } catch {
    return 2;
  }
}

/** Shopify price-list errors name the scale when our amount has the wrong one. */
export function decimalPlacesFromShopifyError(message: string): number | null {
  const match = String(message || "").match(/(\d+)\s+decimal/i);
  if (!match) return null;
  const places = Number(match[1]);
  return Number.isInteger(places) && places >= 0 && places <= 6 ? places : null;
}

/**
 * Round a major-unit amount up.
 * 0 decimal places: next whole unit (160 stays 160, 160.01 becomes 161).
 * 2 or more: next 0.05 of the major unit (1.533 becomes 1.55, 0.307 becomes 0.350).
 * 1 decimal place cannot show 0.05, so it steps by 0.1.
 */
export function roundFeeUp(major: number, decimalPlaces: number): number {
  if (!Number.isFinite(major) || major <= 0) return 0;
  const places = Math.max(0, Math.min(6, Math.round(decimalPlaces)));
  if (places === 0) return Math.ceil(major - 1e-9);
  const factor = 10 ** places;
  const minor = Math.round(major * factor + 1e-8);
  const stepMinor = places >= 2 ? 5 * 10 ** (places - 2) : 1;
  const remainder = minor % stepMinor;
  const rounded = remainder === 0 ? minor : minor + (stepMinor - remainder);
  return rounded / factor;
}

export function formatFeeAmount(major: number, decimalPlaces: number): string {
  const places = Math.max(0, Math.min(6, Math.round(decimalPlaces)));
  return (Number.isFinite(major) ? major : 0).toFixed(places);
}

/**
 * Shopify's currencies.js `rates` values are USD per 1 unit of that currency.
 * Returns presentment units per 1 shop-currency unit.
 */
export function presentmentPerShopUnit(
  rates: Record<string, number>,
  shopCurrency: string,
  presentmentCurrency: string,
): number {
  const shop = String(shopCurrency || "").trim().toUpperCase();
  const dest = String(presentmentCurrency || "").trim().toUpperCase();
  if (!shop || !dest) return 0;
  if (shop === dest) return 1;
  const shopRate = Number(rates[shop]);
  const destRate = Number(rates[dest]);
  if (!(shopRate > 0) || !(destRate > 0)) return 0;
  return shopRate / destRate;
}

/** Quoted JSON from the shop's `/services/javascripts/currencies.js`. */
export function parseShopifyCurrencyRates(source: string): Record<string, number> {
  const key = source.indexOf("rates");
  if (key < 0) return {};
  const open = source.indexOf("{", key);
  if (open < 0) return {};
  let depth = 0;
  let end = -1;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return {};
  try {
    const parsed = JSON.parse(source.slice(open, end + 1)) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [code, value] of Object.entries(parsed)) {
      const rate = Number(value);
      if (rate > 0) out[code.toUpperCase()] = rate;
    }
    return out;
  } catch {
    return {};
  }
}

export function feeForCurrency(opts: {
  /** Shop-currency cents. 100 is 1.00 in the shop currency. */
  surchargeCents: number;
  /** Presentment units per 1 shop-currency unit. 1 when the currencies match. */
  rate: number;
  decimalPlaces: number;
}): string {
  const cents = Math.round(Number(opts.surchargeCents) || 0);
  const rate = opts.rate > 0 ? opts.rate : 0;
  if (cents <= 0 || !(rate > 0)) return formatFeeAmount(0, opts.decimalPlaces);
  const major = (cents / 100) * rate;
  return formatFeeAmount(roundFeeUp(major, opts.decimalPlaces), opts.decimalPlaces);
}
