import { describe, expect, it } from "vitest";
import {
  normalizePressEmail,
  parsePressCodeForSave,
  pressBalanceSpendDecision,
  pressCodesMatch,
} from "./my-pet-press-code-rules";

describe("normalizePressEmail", () => {
  it("folds gmail dots, plus-tags, and googlemail onto one address", () => {
    expect(normalizePressEmail(" Me.Foo+news@Gmail.com ")).toBe("mefoo@gmail.com");
    expect(normalizePressEmail("me.foo@googlemail.com")).toBe("mefoo@gmail.com");
    expect(normalizePressEmail("me+other@gmail.com")).toBe("me@gmail.com");
  });

  it("strips plus-tags on other domains and keeps their dots", () => {
    expect(normalizePressEmail("First.Last+shop@Outlook.com")).toBe("first.last@outlook.com");
  });

  it("rejects addresses that are not an inbox", () => {
    expect(normalizePressEmail("not-an-email")).toBeNull();
    expect(normalizePressEmail("+tag@gmail.com")).toBeNull();
    expect(normalizePressEmail("...@gmail.com")).toBeNull();
  });
});

describe("parsePressCodeForSave", () => {
  it("clears a blank code and keeps a valid one", () => {
    expect(parsePressCodeForSave("  ")).toEqual({ ok: true, code: null });
    expect(parsePressCodeForSave("Press-2026")).toEqual({ ok: true, code: "Press-2026" });
  });

  it("rejects spaces and very short codes", () => {
    expect(parsePressCodeForSave("no spaces").ok).toBe(false);
    expect(parsePressCodeForSave("ab").ok).toBe(false);
  });
});

describe("pressCodesMatch", () => {
  it("matches case-insensitively and ignores surrounding space", () => {
    expect(pressCodesMatch("Press-2026", " press-2026 ")).toBe(true);
  });

  it("rejects a missing code, a wrong code, and a different length", () => {
    expect(pressCodesMatch(null, "press-2026")).toBe(false);
    expect(pressCodesMatch("", "press-2026")).toBe(false);
    expect(pressCodesMatch("Press-2026", "Press-2027")).toBe(false);
    expect(pressCodesMatch("Press-2026", "Press-20261")).toBe(false);
  });
});

describe("pressBalanceSpendDecision", () => {
  const base = { dailyCount: 1, dailyLimit: 20, productCount: 0, perListing: 2, balanceRemaining: 2 };

  it("spends a free design before the balance, on any product", () => {
    expect(pressBalanceSpendDecision(base)).toBe("free_design");
    expect(pressBalanceSpendDecision({ ...base, productCount: 1 })).toBe("free_design");
  });

  it("spends the balance only after this product's free allowance is used", () => {
    expect(pressBalanceSpendDecision({ ...base, productCount: 2 })).toBe("press_balance");
    expect(pressBalanceSpendDecision({ ...base, productCount: 3, balanceRemaining: 1 })).toBe("press_balance");
  });

  it("stops at the listing cap when the balance is gone, and the daily cap first", () => {
    expect(pressBalanceSpendDecision({ ...base, productCount: 2, balanceRemaining: 0 })).toBe("listing_cap");
    expect(pressBalanceSpendDecision({ ...base, dailyCount: 20, productCount: 0 })).toBe("daily_cap");
    expect(pressBalanceSpendDecision({ ...base, dailyCount: 20, productCount: 2, balanceRemaining: 2 })).toBe("daily_cap");
  });
});
