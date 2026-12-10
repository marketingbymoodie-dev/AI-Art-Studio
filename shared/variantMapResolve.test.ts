import { describe, expect, it } from "vitest";
import {
  capVariantSelectionForShopifyLimit,
  countActiveVariantMapKeys,
  hasExactVariantMapping,
  hasVariantMappingForColor,
  normalizeSelectionId,
  resolveVariantForSizeOnly,
  resolveVariantFromMap,
  SHOPIFY_MAX_VARIANTS_PER_PRODUCT,
} from "./variantMapResolve";

describe("normalizeSelectionId", () => {
  it("treats pillow dimension id formats as the same size", () => {
    expect(normalizeSelectionId("14x14")).toBe("14-14");
    expect(normalizeSelectionId("14-x-14")).toBe("14-14");
    expect(normalizeSelectionId("14-14")).toBe("14-14");
    expect(normalizeSelectionId("14 x 14")).toBe("14-14");
  });

  it("does not rewrite apparel sizes that contain an x", () => {
    expect(normalizeSelectionId("xl")).toBe("xl");
    expect(normalizeSelectionId("2xl")).toBe("2xl");
    expect(normalizeSelectionId("2_xl")).toBe("2xl");
  });

  it("matches multi-word colour slugs across underscore / hyphen / space", () => {
    expect(normalizeSelectionId("caribbean_blue")).toBe(normalizeSelectionId("caribbean-blue"));
    expect(normalizeSelectionId("Heather Dark Grey")).toBe(normalizeSelectionId("heather-dark-grey"));
    expect(normalizeSelectionId("black")).toBe("black");
  });
});

describe("resolveVariantForSizeOnly", () => {
  const phoneMap = {
    "iphone_13:black": { printifyVariantId: 101, providerId: 1 },
    "iphone_13:clear": { printifyVariantId: 102, providerId: 1 },
    "iphone_14_pro:black": { printifyVariantId: 201, providerId: 1 },
  };

  it("finds any colour for a phone model size", () => {
    const hit = resolveVariantForSizeOnly(phoneMap, "iphone_13");
    expect(hit?.entry.printifyVariantId).toBe(101);
    expect(hit?.key).toBe("iphone_13:black");
  });

  it("returns null when size is missing", () => {
    expect(resolveVariantForSizeOnly(phoneMap, "galaxy_s23")).toBeNull();
  });
});

describe("resolveVariantFromMap default colour → size-only", () => {
  const aopLeggingsMap = {
    "xs:white": { printifyVariantId: 11, providerId: 29 },
    "s:white": { printifyVariantId: 12, providerId: 29 },
    "m:white": { printifyVariantId: 13, providerId: 29 },
    "l:white": { printifyVariantId: 14, providerId: 29 },
    "xl:white": { printifyVariantId: 15, providerId: 29 },
    "2xl:white": { printifyVariantId: 16, providerId: 29 },
  };

  it("resolves AOP dummy colour when client sends default (empty color dropdown)", () => {
    const hit = resolveVariantFromMap(aopLeggingsMap, "l", "default", {
      allowSizeFallbackForColor: true,
    });
    expect(hit?.entry.printifyVariantId).toBe(14);
    expect(hit?.key).toBe("l:white");
  });

  it("resolves when colorId is omitted entirely", () => {
    const hit = resolveVariantFromMap(aopLeggingsMap, "L", "", {
      allowSizeFallbackForColor: true,
    });
    expect(hit?.entry.printifyVariantId).toBe(14);
  });

  it("does not pick a different colour when the customer explicitly chose one", () => {
    expect(resolveVariantFromMap(aopLeggingsMap, "l", "black")).toBeNull();
  });
});

describe("resolveVariantFromMap vs junk phone colour", () => {
  const phoneMap = {
    "iphone_13:black": { printifyVariantId: 101, providerId: 1 },
  };

  it("exact lookup fails for Model fragment colour", () => {
    expect(resolveVariantFromMap(phoneMap, "iphone_13", "12_pro")).toBeNull();
  });

  it("size-only helper recovers the variant", () => {
    expect(resolveVariantForSizeOnly(phoneMap, "iphone_13")?.entry.printifyVariantId).toBe(101);
  });
});

describe("colour spelling", () => {
  const map = {
    "s:dark_heather": { printifyVariantId: 63290 },
    "m:dark_heather": { printifyVariantId: 63291 },
    "s:black": { printifyVariantId: 38164 },
    "m:black": { printifyVariantId: 38165 },
  };

  it("resolves dark-heather to the stored dark_heather Printify id", () => {
    const hit = resolveVariantFromMap(map, "S", "dark-heather");
    expect(hit?.entry.printifyVariantId).toBe(63290);
    expect(hit?.key).toBe("s:dark_heather");
    expect(hasExactVariantMapping(map, "S", "dark-heather")).toBe(true);
    expect(hasVariantMappingForColor(map, "dark-heather")).toBe(true);
  });

  it("keeps Black on the Black variant", () => {
    expect(resolveVariantFromMap(map, "S", "black")?.entry.printifyVariantId).toBe(38164);
    expect(resolveVariantFromMap(map, "S", "Black")?.entry.printifyVariantId).toBe(38164);
    expect(resolveVariantFromMap(map, "S", "dark-heather")?.entry.printifyVariantId).not.toBe(38164);
  });

  it("does not match dark-heather-grey to dark_heather", () => {
    expect(resolveVariantFromMap(map, "S", "dark-heather-grey")).toBeNull();
    expect(hasExactVariantMapping(map, "S", "dark-heather-grey")).toBe(false);
    expect(hasVariantMappingForColor(map, "dark-heather-grey")).toBe(false);
  });

  it("returns no match when two stored colour ids collapse to the same token", () => {
    const both = {
      "s:dark_heather": { printifyVariantId: 1 },
      "s:dark-heather": { printifyVariantId: 2 },
    };
    expect(resolveVariantFromMap(both, "S", "dark_heather")?.entry.printifyVariantId).toBe(1);
    expect(resolveVariantFromMap(both, "M", "dark-heather")).toBeNull();
    expect(hasExactVariantMapping(both, "M", "Dark Heather")).toBe(false);
    expect(hasVariantMappingForColor(both, "Dark Heather")).toBe(false);
  });

  it("still falls back to another size only when the mockup option is set", () => {
    expect(resolveVariantFromMap(map, "XS", "dark-heather")).toBeNull();
    expect(resolveVariantFromMap(map, "XS", "dark-heather", { allowSizeFallbackForColor: true })?.entry.printifyVariantId).toBe(63290);
  });
});

describe("colour spelling", () => {
  const map = {
    "s:dark_heather": { printifyVariantId: 63290 },
    "m:dark_heather": { printifyVariantId: 63291 },
    "s:black": { printifyVariantId: 38164 },
    "m:black": { printifyVariantId: 38165 },
  };

  it("resolves dark-heather to the stored dark_heather Printify id", () => {
    const hit = resolveVariantFromMap(map, "S", "dark-heather");
    expect(hit?.entry.printifyVariantId).toBe(63290);
    expect(hit?.key).toBe("s:dark_heather");
    expect(hasExactVariantMapping(map, "S", "dark-heather")).toBe(true);
    expect(hasVariantMappingForColor(map, "dark-heather")).toBe(true);
  });

  it("keeps Black on the Black variant", () => {
    expect(resolveVariantFromMap(map, "S", "black")?.entry.printifyVariantId).toBe(38164);
    expect(resolveVariantFromMap(map, "S", "Black")?.entry.printifyVariantId).toBe(38164);
    expect(resolveVariantFromMap(map, "S", "dark-heather")?.entry.printifyVariantId).not.toBe(38164);
  });

  it("does not match dark-heather-grey to dark_heather", () => {
    expect(resolveVariantFromMap(map, "S", "dark-heather-grey")).toBeNull();
    expect(hasExactVariantMapping(map, "S", "dark-heather-grey")).toBe(false);
    expect(hasVariantMappingForColor(map, "dark-heather-grey")).toBe(false);
  });

  it("returns no match when two stored colour ids collapse to the same token", () => {
    const both = {
      "s:dark_heather": { printifyVariantId: 1 },
      "s:dark-heather": { printifyVariantId: 2 },
    };
    expect(resolveVariantFromMap(both, "S", "dark_heather")?.entry.printifyVariantId).toBe(1);
    expect(resolveVariantFromMap(both, "M", "dark-heather")).toBeNull();
    expect(hasExactVariantMapping(both, "M", "Dark Heather")).toBe(false);
    expect(hasVariantMappingForColor(both, "Dark Heather")).toBe(false);
  });

  it("still falls back to another size only when the mockup option is set", () => {
    expect(resolveVariantFromMap(map, "XS", "dark-heather")).toBeNull();
    expect(resolveVariantFromMap(map, "XS", "dark-heather", { allowSizeFallbackForColor: true })?.entry.printifyVariantId).toBe(63290);
  });
});

describe("capVariantSelectionForShopifyLimit", () => {
  function denseMap(sizes: string[], colors: string[]) {
    const map: Record<string, { printifyVariantId: number; providerId: number }> = {};
    let id = 1;
    for (const s of sizes) {
      for (const c of colors) {
        map[`${s}:${c}`] = { printifyVariantId: id++, providerId: 1 };
      }
    }
    return map;
  }

  it("keeps all sizes and trims colors to stay under 100", () => {
    const sizes = ["xs", "s", "m", "l", "xl", "2xl"];
    const colors = Array.from({ length: 20 }, (_, i) => `c${i}`);
    const map = denseMap(sizes, colors);
    expect(countActiveVariantMapKeys(map, sizes, colors)).toBe(120);

    expect(capVariantSelectionForShopifyLimit(sizes, colors, map).capped).toBe(false);
    expect(SHOPIFY_MAX_VARIANTS_PER_PRODUCT).toBe(2048);

    const capped = capVariantSelectionForShopifyLimit(sizes, colors, map, 100);
    expect(capped.capped).toBe(true);
    expect(capped.variantCount).toBeLessThanOrEqual(100);
    expect(capped.sizeIds).toEqual(sizes);
    expect(capped.colorIds.length).toBe(16); // 6 * 16 = 96
  });

  it("no-ops when already under the limit", () => {
    const sizes = ["s", "m"];
    const colors = ["black", "white"];
    const map = denseMap(sizes, colors);
    const capped = capVariantSelectionForShopifyLimit(sizes, colors, map);
    expect(capped.capped).toBe(false);
    expect(capped.variantCount).toBe(4);
  });
});
