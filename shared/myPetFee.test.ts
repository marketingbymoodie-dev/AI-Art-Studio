import { describe, expect, it } from "vitest";
import {
  currencyDecimalPlaces,
  decimalPlacesFromShopifyError,
  feeForCurrency,
  parseShopifyCurrencyRates,
  presentmentPerShopUnit,
  roundFeeUp,
} from "./myPetFee";

describe("my pet generation fee", () => {
  it("reads decimal places from the currency, including currencies with no minor unit", () => {
    expect(currencyDecimalPlaces("USD")).toBe(2);
    expect(currencyDecimalPlaces("AUD")).toBe(2);
    expect(currencyDecimalPlaces("SEK")).toBe(2);
    expect(currencyDecimalPlaces("JPY")).toBe(0);
    expect(currencyDecimalPlaces("KRW")).toBe(0);
    expect(currencyDecimalPlaces("KWD")).toBe(3);
    expect(currencyDecimalPlaces("BHD")).toBe(3);
  });

  it("keeps USD $1.00 and rounds a converting 2-decimal currency up to the next 0.05", () => {
    expect(feeForCurrency({ surchargeCents: 100, rate: 1, decimalPlaces: 2 })).toBe("1.00");
    // Live Petposterous market rate. 1.533 is not on a 5-cent step.
    expect(feeForCurrency({ surchargeCents: 100, rate: 1.533, decimalPlaces: 2 })).toBe("1.55");
    expect(roundFeeUp(1.5, 2)).toBe(1.5);
    expect(roundFeeUp(1.51, 2)).toBe(1.55);
  });

  it("rounds a 0-decimal currency up to the next whole unit", () => {
    expect(feeForCurrency({ surchargeCents: 100, rate: 161.593, decimalPlaces: 0 })).toBe("162");
    expect(feeForCurrency({ surchargeCents: 100, rate: 160, decimalPlaces: 0 })).toBe("160");
    expect(roundFeeUp(160.01, 0)).toBe(161);
    expect(String(roundFeeUp(161.2, 0))).not.toMatch(/\./);
  });

  it("rounds a 3-decimal currency up to the next 0.05 of the major unit", () => {
    expect(feeForCurrency({ surchargeCents: 100, rate: 0.307, decimalPlaces: 3 })).toBe("0.350");
    expect(roundFeeUp(0.3, 3)).toBe(0.3);
    expect(roundFeeUp(0.301, 3)).toBe(0.35);
  });

  it("does not depend on the shirt price", () => {
    const aud = feeForCurrency({ surchargeCents: 100, rate: 1.533, decimalPlaces: 2 });
    expect(aud).toBe("1.55");
    expect(feeForCurrency({ surchargeCents: 100, rate: 1.533, decimalPlaces: 2 })).toBe(aud);
  });

  it("converts Shopify's published USD-per-unit rates", () => {
    const rates = parseShopifyCurrencyRates(
      'var Currency = { rates: {"USD":1.0,"AUD":0.649258,"JPY":0.00618837,"KWD":0.307}, updated: 1 };',
    );
    expect(presentmentPerShopUnit(rates, "USD", "USD")).toBe(1);
    const aud = presentmentPerShopUnit(rates, "USD", "AUD");
    expect(feeForCurrency({ surchargeCents: 100, rate: aud, decimalPlaces: 2 })).toBe("1.55");
    const jpy = presentmentPerShopUnit(rates, "USD", "JPY");
    expect(feeForCurrency({ surchargeCents: 100, rate: jpy, decimalPlaces: 0 })).toBe("162");
  });

  it("takes a decimal scale from a Shopify price-list error", () => {
    expect(decimalPlacesFromShopifyError("Amount must have 0 decimal places for JPY")).toBe(0);
    expect(decimalPlacesFromShopifyError("Price must have 3 decimal places")).toBe(3);
    expect(decimalPlacesFromShopifyError("variant not found")).toBeNull();
  });
});
