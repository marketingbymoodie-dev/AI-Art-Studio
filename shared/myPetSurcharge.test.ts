import { describe, expect, it } from "vitest";
import { inferRoundUpIncrement, myPetPlusCents, presentmentCents } from "./myPetSurcharge";

describe("myPetPlusCents", () => {
  it("is the configured surcharge in the shop currency", () => {
    expect(myPetPlusCents(2995, 100, 1)).toBe(100);
    expect(myPetPlusCents(3395, 100, 1, 100)).toBe(100);
    expect(myPetPlusCents(2995, 0, 1)).toBe(0);
  });

  it("is the difference of the two prices rounded up, not the rounded surcharge", () => {
    const aud = 1.53;
    // $29.95 → 45.8235 → A$46.00; $30.95 → 47.3535 → A$48.00.
    expect(presentmentCents(2995, aud, 100)).toBe(4600);
    expect(presentmentCents(3095, aud, 100)).toBe(4800);
    expect(myPetPlusCents(2995, 100, aud, 100)).toBe(200);
    // Same rate, a base that does not cross an extra dollar: $29.00 → 45, $30.00 → 46.
    expect(myPetPlusCents(2900, 100, aud, 100)).toBe(100);
  });

  it("learns the increment from Shopify's presentment prices", () => {
    const aud = 1.53;
    const pairs = [2995, 3395, 3795].map((shopCents) => ({
      shopCents,
      presentmentCents: presentmentCents(shopCents, aud, 100),
    }));
    expect(inferRoundUpIncrement(pairs, aud, "AUD")).toBe(100);
    expect(inferRoundUpIncrement(pairs, 1, "USD")).toBe(1);
    expect(inferRoundUpIncrement([], aud, "EUR")).toBe(5);
  });
});
