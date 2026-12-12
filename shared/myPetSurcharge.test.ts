import { describe, expect, it } from "vitest";
import { inferRoundUpIncrement, myPetPlusCents, presentmentCents } from "./myPetSurcharge";

describe("myPetPlusCents", () => {
  it("is the configured surcharge in the shop currency", () => {
    expect(myPetPlusCents(2995, 100, 1)).toBe(100);
    expect(myPetPlusCents(3395, 100, 1, 100)).toBe(100);
    expect(myPetPlusCents(2995, 0, 1)).toBe(0);
  });

  it("is the difference of the two prices rounded up, not the rounded surcharge", () => {
    const aud = 1.533;
    // Live Petposterous rate. $29.95 → 45.91335 → A$46.00; $30.95 → 47.44635 → A$48.00.
    expect(presentmentCents(2995, aud, 100)).toBe(4600);
    expect(presentmentCents(3095, aud, 100)).toBe(4800);
    expect(myPetPlusCents(2995, 100, aud, 100, 4600)).toBe(200);
    // Cent-rounding that same $1 is A$1.54, which is the figure the button was showing.
    expect(Math.round(100 * aud)).toBe(153);
    expect(Math.round(3101 * aud) - 4600).toBe(154);
    // 2XL $33.95 → A$53.00; $34.95 → A$54.00. The extra dollar does not cross a second boundary.
    expect(myPetPlusCents(3395, 100, aud, 100, 5300)).toBe(100);
    // $29.00 → A$45.00; $30.00 → A$46.00. One dollar, not two.
    expect(myPetPlusCents(2900, 100, aud, 100)).toBe(100);
  });

  it("uses the market round-up step for a converted currency", () => {
    const aud = 1.533;
    const unrounded = [{ shopCents: 2995, presentmentCents: Math.round(2995 * aud) }];
    expect(inferRoundUpIncrement(unrounded, aud, "AUD")).toBe(100);
    expect(inferRoundUpIncrement([], 1, "USD")).toBe(1);
    expect(inferRoundUpIncrement([], aud, "EUR")).toBe(5);
  });
});
