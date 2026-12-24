import { describe, expect, it } from "vitest";
import {
  darkHeatherCorrectionAllowed,
  mockupRefreshAllowed,
  mockupRefreshShopAllowed,
  parseMockupRefreshRequest,
  productHasColour,
} from "./catalogueMockupRefresh";

describe("catalogue mockup refresh request", () => {
  it("defaults to a dry-run batch and pins a single product to one row", () => {
    expect(parseMockupRefreshRequest({ blueprintId: 145, colour: "Dark Heather" })).toEqual({
      blueprintId: 145,
      colour: "Dark Heather",
      shopifyProductId: "",
      dryRun: true,
      limit: 5,
      offset: 0,
    });
    expect(parseMockupRefreshRequest({
      blueprintId: 145,
      colour: "Dark Heather",
      shopifyProductId: "gid://shopify/Product/9835697733889",
      dryRun: false,
      limit: 20,
      offset: 10,
    })).toMatchObject({
      shopifyProductId: "9835697733889",
      dryRun: false,
      limit: 1,
      offset: 0,
    });
  });

  it("refuses a missing colour and stays off production", () => {
    expect(parseMockupRefreshRequest({ blueprintId: 145 })).toEqual({ error: "Choose a colour." });
    expect(productHasColour("Dark Heather", ["White", "dark heather"])).toBe(true);
    expect(productHasColour("Dark Heather", ["Sport Grey"])).toBe(false);
    expect(mockupRefreshAllowed({ RAILWAY_ENVIRONMENT_NAME: "Staging" })).toBe(true);
    expect(mockupRefreshAllowed({ RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(false);
    expect(darkHeatherCorrectionAllowed({ RAILWAY_ENVIRONMENT_NAME: "Staging" })).toBe(true);
    expect(darkHeatherCorrectionAllowed({ RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(false);
    expect(mockupRefreshShopAllowed("petstage.myshopify.com")).toBe(true);
    expect(mockupRefreshShopAllowed("ai-art-studio-staging.myshopify.com")).toBe(true);
    expect(mockupRefreshShopAllowed("h7epay-gh.myshopify.com")).toBe(false);
  });
});
