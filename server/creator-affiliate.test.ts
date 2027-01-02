import { describe, expect, it } from "vitest";
import {
  affiliateCreatorFromSignals,
  affiliateDiscountShops,
  creatorForAffiliateLine,
  creatorUsernameFromNoteAttributes,
  discountCodesFromOrder,
  channelForAffiliateCredit,
  creatorChannelFromNoteAttributes,
  affiliateRefStillOpen,
  affiliateReferralFromClient,
  creatorAffiliateWindowDays,
  creatorSharePctForChannel,
  formatCreatorDiscountCode,
  isPetposterousAffiliateShop,
  normalizeDiscountCode,
} from "./creator-affiliate";

const stagingOff = { RAILWAY_ENVIRONMENT_NAME: "staging" };
const stagingOn = {
  RAILWAY_ENVIRONMENT_NAME: "staging",
  CREATOR_AFFILIATE_TEST_SHOPS: "petstage.myshopify.com",
};
const productionWithList = {
  RAILWAY_ENVIRONMENT_NAME: "production",
  CREATOR_AFFILIATE_TEST_SHOPS: "petstage.myshopify.com",
  NODE_ENV: "production",
};

describe("Petposterous affiliate shop", () => {
  it("always accepts the real Petposterous shop", () => {
    expect(isPetposterousAffiliateShop("h7epay-gh.myshopify.com", stagingOff)).toBe(true);
    expect(isPetposterousAffiliateShop("https://h7epay-gh.myshopify.com/", stagingOff)).toBe(true);
    expect(isPetposterousAffiliateShop("h7epay-gh", productionWithList)).toBe(true);
  });

  it("credits Pet Stage only from the staging test allowlist", () => {
    expect(isPetposterousAffiliateShop("petstage.myshopify.com", stagingOff)).toBe(false);
    expect(isPetposterousAffiliateShop("petstage.myshopify.com", stagingOn)).toBe(true);
    expect(isPetposterousAffiliateShop("https://petstage.myshopify.com/", stagingOn)).toBe(true);
    expect(isPetposterousAffiliateShop("petstage", stagingOn)).toBe(true);
  });

  it("ignores the test allowlist on production", () => {
    expect(isPetposterousAffiliateShop("petstage.myshopify.com", productionWithList)).toBe(false);
    expect(isPetposterousAffiliateShop("https://petstage.myshopify.com/", productionWithList)).toBe(false);
    expect(isPetposterousAffiliateShop("h7epay-gh.myshopify.com", productionWithList)).toBe(true);
    expect(isPetposterousAffiliateShop("petstage.myshopify.com", {
      NODE_ENV: "production",
      CREATOR_AFFILIATE_TEST_SHOPS: "petstage.myshopify.com",
    })).toBe(false);
  });

  it("does not credit any other shop", () => {
    expect(isPetposterousAffiliateShop("whi6jd-nv.myshopify.com", stagingOn)).toBe(false);
  });
});

describe("creator note attributes", () => {
  it("reads the cart attribute Shopify copies onto the order", () => {
    expect(
      creatorUsernameFromNoteAttributes({
        note_attributes: [{ name: "_creator_username", value: "Jane_Doe" }],
      }),
    ).toBe("janedoe");
  });

  it("accepts a ref attribute", () => {
    expect(
      creatorUsernameFromNoteAttributes({
        noteAttributes: [{ key: "ref", value: "max-studio" }],
      }),
    ).toBe("max-studio");
  });

  it("ignores a username that cannot be a creator handle", () => {
    expect(
      creatorUsernameFromNoteAttributes({
        note_attributes: [{ name: "_creator_username", value: "x" }],
      }),
    ).toBeNull();
  });

  it("reads order discount codes and lets a mapped code beat the referral", () => {
    expect(
      discountCodesFromOrder({
        discount_codes: [{ code: "madclowncore-k7q2mx", amount: "1.00", type: "percentage" }],
        discount_applications: [{ title: "Summer sale" }],
      }),
    ).toEqual(["MADCLOWNCORE-K7Q2MX"]);
    expect(
      affiliateCreatorFromSignals(
        { creatorId: "from-code" },
        { creatorId: "from-link" },
      ),
    ).toEqual({ creator: { creatorId: "from-code" }, source: "code" });
    expect(affiliateCreatorFromSignals(null, { creatorId: "from-link" })).toEqual({
      creator: { creatorId: "from-link" },
      source: "link",
    });
  });

  it("builds a code that is not the bare username", () => {
    const code = formatCreatorDiscountCode("madclowncore", "K7Q2MX");
    expect(code).toBe("MADCLOWNCORE-K7Q2MX");
    expect(code).not.toBe(normalizeDiscountCode("madclowncore"));
    expect(formatCreatorDiscountCode("max-studio", "ab")).toBe("");
  });

  it("records an ad click and keeps a code-only order organic", () => {
    expect(
      creatorChannelFromNoteAttributes({
        note_attributes: [{ name: "_creator_channel", value: "ad" }],
      }),
    ).toBe("ad");
    expect(
      channelForAffiliateCredit({
        source: "link",
        noteChannel: "ad",
        noteUsername: "madclowncore",
        creditedUsername: "madclowncore",
      }),
    ).toBe("ad");
    expect(
      channelForAffiliateCredit({
        source: "code",
        noteChannel: "ad",
        noteUsername: "someone-else",
        creditedUsername: "madclowncore",
      }),
    ).toBe("organic");
    expect(
      channelForAffiliateCredit({
        source: "code",
        noteChannel: "ad",
        noteUsername: "madclowncore",
        creditedUsername: "madclowncore",
      }),
    ).toBe("ad");
    expect(creatorSharePctForChannel("ad", 80, null)).toBe(80);
    expect(creatorSharePctForChannel("ad", 80, 40)).toBe(40);
    expect(creatorSharePctForChannel("organic", 80, 40)).toBe(80);
  });

  it("keeps a referral inside CREATOR_AFFILIATE_WINDOW_DAYS and drops it after", () => {
    expect(creatorAffiliateWindowDays({})).toBe(60);
    expect(creatorAffiliateWindowDays({ CREATOR_AFFILIATE_WINDOW_DAYS: "14" })).toBe(14);
    const now = Date.parse("2026-12-13T00:00:00.000Z");
    const day = 24 * 60 * 60;
    expect(affiliateRefStillOpen(null, now, 60)).toBe(true);
    expect(affiliateRefStillOpen(Math.floor(now / 1000) - 59 * day, now, 60)).toBe(true);
    expect(affiliateRefStillOpen(Math.floor(now / 1000) - 61 * day, now, 60)).toBe(false);
  });

  it("creates Shopify codes only on the staging test shops", () => {
    expect(affiliateDiscountShops(stagingOn)).toEqual(["petstage.myshopify.com"]);
    expect(affiliateDiscountShops(stagingOff)).toEqual([]);
    expect(affiliateDiscountShops(productionWithList)).toEqual(["h7epay-gh.myshopify.com"]);
  });

  it("reads a referral the storefront put on the generate body", () => {
    expect(affiliateReferralFromClient({})).toBeNull();
    expect(affiliateReferralFromClient({ affiliateRef: "MadClownCore", affiliateChannel: "ad", affiliateRefAt: 1700000000 })).toEqual({
      username: "madclowncore",
      channel: "ad",
      refAtSec: 1700000000,
    });
    expect(affiliateReferralFromClient({ affiliateRef: "!" })).toBeNull();
  });

  it("keeps a line creator ahead of the order ref", () => {
    expect(creatorForAffiliateLine({ creatorId: "line" }, { creatorId: "order" })).toEqual({
      creatorId: "line",
    });
    expect(creatorForAffiliateLine(null, { creatorId: "order" })).toEqual({ creatorId: "order" });
  });
});
