import { describe, expect, it } from "vitest";
import {
  creatorForAffiliateLine,
  creatorUsernameFromNoteAttributes,
  isPetposterousAffiliateShop,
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

  it("keeps a line creator ahead of the order ref", () => {
    expect(creatorForAffiliateLine({ creatorId: "line" }, { creatorId: "order" })).toEqual({
      creatorId: "line",
    });
    expect(creatorForAffiliateLine(null, { creatorId: "order" })).toEqual({ creatorId: "order" });
  });
});
