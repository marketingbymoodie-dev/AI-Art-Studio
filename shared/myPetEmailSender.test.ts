import { describe, expect, it } from "vitest";
import {
  MY_PET_EMAIL_TEST_FROM,
  MY_PET_PRESS_EMAIL_REPLY_TO,
  defaultMyPetEmailSender,
  resolveMyPetEmailSender,
} from "./myPetEmailSender";

const PETPOSTEROUS = {
  from: "Petposterous <hello@notify.petposterous.com>",
  replyTo: MY_PET_PRESS_EMAIL_REPLY_TO,
};

describe("resolveMyPetEmailSender", () => {
  it("sends Petposterous shop mail from the verified domain", () => {
    expect(resolveMyPetEmailSender({ shopDomain: "h7epay-gh.myshopify.com", settings: null, resendFrom: "Other <other@example.com>" })).toEqual(PETPOSTEROUS);
    expect(resolveMyPetEmailSender({ shopDomain: "h7epay-gh", settings: defaultMyPetEmailSender("h7epay-gh") })).toEqual(PETPOSTEROUS);
  });

  it("sends Pet Stage mail from the same verified domain", () => {
    expect(resolveMyPetEmailSender({ shopDomain: "petstage.myshopify.com", settings: null })).toEqual(PETPOSTEROUS);
    expect(resolveMyPetEmailSender({ shopDomain: "https://petstage.myshopify.com/admin", settings: { fromAddress: null } })).toEqual(PETPOSTEROUS);
  });

  it("uses a saved sender before the shop default", () => {
    expect(resolveMyPetEmailSender({
      shopDomain: "petstage.myshopify.com",
      settings: { fromName: "Studio", fromAddress: "hello@studio.example", replyTo: "reply@studio.example" },
      resendFrom: "Ignored <ignored@example.com>",
    })).toEqual({ from: "Studio <hello@studio.example>", replyTo: "reply@studio.example" });
  });

  it("falls back for an unknown shop and never uses the Petposterous sender", () => {
    expect(resolveMyPetEmailSender({
      shopDomain: "some-other-merchant.myshopify.com",
      settings: null,
      resendFrom: "Other Shop <hello@other.example>",
    })).toEqual({ from: "Other Shop <hello@other.example>" });
    expect(resolveMyPetEmailSender({
      shopDomain: "some-other-merchant.myshopify.com",
      settings: { fromName: null, fromAddress: null, replyTo: null },
    })).toEqual({ from: MY_PET_EMAIL_TEST_FROM });
    expect(defaultMyPetEmailSender("some-other-merchant.myshopify.com")).toEqual({
      fromName: null,
      fromAddress: null,
      replyTo: null,
    });
  });
});
