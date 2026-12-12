import { describe, expect, it } from "vitest";
import {
  creatorForAffiliateLine,
  creatorUsernameFromNoteAttributes,
  isPetposterousAffiliateShop,
} from "./creator-affiliate";

describe("Petposterous affiliate shop", () => {
  it("accepts Petposterous and the Pet Stage demo store", () => {
    expect(isPetposterousAffiliateShop("h7epay-gh.myshopify.com")).toBe(true);
    expect(isPetposterousAffiliateShop("https://h7epay-gh.myshopify.com/")).toBe(true);
    expect(isPetposterousAffiliateShop("h7epay-gh")).toBe(true);
    expect(isPetposterousAffiliateShop("petstage.myshopify.com")).toBe(true);
    expect(isPetposterousAffiliateShop("https://petstage.myshopify.com/")).toBe(true);
    expect(isPetposterousAffiliateShop("whi6jd-nv.myshopify.com")).toBe(false);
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
