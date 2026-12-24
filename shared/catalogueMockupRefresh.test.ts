import { describe, expect, it } from "vitest";
import {
  colourIsProductHero,
  darkHeatherCorrectionAllowed,
  firstProductColour,
  heroFixDecision,
  mediaReplacementIndex,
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
      mode: "refresh",
    });
    expect(parseMockupRefreshRequest({
      blueprintId: 145,
      colour: "Dark Heather",
      mode: "fix-hero",
    })).toMatchObject({ mode: "fix-hero", dryRun: true });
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

  it("moves the hero only when the colour is first and its image is not already first", () => {
    expect(firstProductColour(["Dark Heather", "White"], "White")).toBe("Dark Heather");
    expect(colourIsProductHero("Dark Heather", "Dark Heather", "Dark Heather")).toBe(true);
    expect(colourIsProductHero("Dark Heather", "White", "White")).toBe(false);
    expect(heroFixDecision({
      colour: "Dark Heather",
      firstColour: "Dark Heather",
      defaultVariantColour: "Dark Heather",
      firstMediaId: "ivory",
      colourMediaId: "heather",
    })).toEqual({ firstColour: true, action: "would move", reason: "" });
    expect(heroFixDecision({
      colour: "Dark Heather",
      firstColour: "Dark Heather",
      defaultVariantColour: "Dark Heather",
      firstMediaId: "heather",
      colourMediaId: "heather",
    })).toEqual({ firstColour: true, action: "skip", reason: "already first" });
    expect(heroFixDecision({
      colour: "Dark Heather",
      firstColour: "White",
      defaultVariantColour: "White",
      firstMediaId: "white",
      colourMediaId: "heather",
    })).toEqual({ firstColour: false, action: "skip", reason: "not first colour" });
  });

  it("puts a replacement mockup back in the slot of the image it replaces", () => {
    expect(mediaReplacementIndex(["white", "heather-old", "navy"], ["heather-old"])).toBe(1);
    expect(mediaReplacementIndex(["heather-old", "white"], ["heather-old"])).toBe(0);
    expect(mediaReplacementIndex(["white", "navy"], ["missing"])).toBeNull();
  });
});
