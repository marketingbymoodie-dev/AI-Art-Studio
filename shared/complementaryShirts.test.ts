import { describe, expect, it } from "vitest";
import { complementaryDesignKey, complementaryPartner, complementaryShirtExcluded, complementaryShirtKind } from "./complementaryShirts";

const soft = {
  title: "Achoo! Softstyle Tee",
  productType: "Unisex Softstyle T-Shirt",
  shopifyProductId: "1",
  status: "active",
};
const comfort = {
  title: "Achoo! Heavyweight Tee",
  productType: "Unisex Garment-Dyed T-shirt",
  shopifyProductId: "2",
  status: "active",
};

describe("complementary shirt pairs", () => {
  it("matches a Softstyle tee with the Comfort Colors shirt of the same design", () => {
    expect(complementaryDesignKey(soft.title)).toBe("achoo");
    expect(complementaryDesignKey(comfort.title)).toBe("achoo");
    expect(complementaryShirtKind(soft.productType, soft.title)).toBe("softstyle");
    expect(complementaryShirtKind(comfort.productType, comfort.title)).toBe("comfort");
    expect(complementaryPartner(soft, [soft, comfort])?.shopifyProductId).toBe("2");
    expect(complementaryPartner(comfort, [soft, comfort])?.shopifyProductId).toBe("1");
  });

  it("waits while only one version is published", () => {
    expect(complementaryPartner(
      { title: "The Unmovable One Heavyweight Tee", productType: comfort.productType, shopifyProductId: "9", status: "active" },
      [],
    )).toBeNull();
  });

  it("leaves custom bases, shadow products, drafts, and ambiguous names unpaired", () => {
    expect(complementaryShirtExcluded("Custom Unisex Softstyle T-Shirt")).toBe(true);
    expect(complementaryShirtExcluded("Custom Unisex Garment-Dyed T-shirt")).toBe(true);
    expect(complementaryShirtExcluded("Custom Design — S / White")).toBe(true);
    expect(complementaryPartner({ ...soft, status: "draft" }, [comfort])).toBeNull();
    expect(complementaryPartner(soft, [comfort, { ...comfort, shopifyProductId: "3", title: "Achoo! Heavyweight Tee" }])).toBeNull();
    expect(complementaryDesignKey("Achoo! T-Shirt")).toBe("achoo");
  });
});
