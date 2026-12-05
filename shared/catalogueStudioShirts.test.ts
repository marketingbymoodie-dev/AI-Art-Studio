import { describe, expect, it } from "vitest";
import {
  cataloguePreviewCacheKey,
  shownPreviewUrl,
  studioPreviewShirts,
} from "./catalogueStudioShirts";

describe("studioPreviewShirts", () => {
  const types = [
    { id: 3, name: "Comforter", blueprintId: 416 },
    { id: 55, name: "Comfort Colors 1717", blueprintId: 706 },
    { id: 4, name: "Cotton Comforter", blueprintId: 2706 },
    { id: 58, name: "Unisex Garment-Dyed T-shirt", blueprintId: 706 },
    { id: 54, name: "Unisex Softstyle T-Shirt", blueprintId: 145 },
  ];

  it("stacks blueprint 145 then 706 and ignores other products", () => {
    expect(studioPreviewShirts(types).map((row) => row.id)).toEqual([54, 55]);
  });

  it("uses the garment-dyed 706 row when Comfort Colors is not on the shop", () => {
    expect(studioPreviewShirts([
      { id: 54, name: "Unisex Softstyle T-Shirt", blueprintId: 145 },
      { id: 58, name: "Unisex Garment-Dyed T-shirt", blueprintId: 706 },
    ]).map((row) => row.name)).toEqual([
      "Unisex Softstyle T-Shirt",
      "Unisex Garment-Dyed T-shirt",
    ]);
  });
});

describe("shownPreviewUrl", () => {
  it("uses the cached colour and otherwise keeps the previous image", () => {
    expect(shownPreviewUrl("blob:black", "blob:white")).toBe("blob:black");
    expect(shownPreviewUrl(undefined, "blob:white")).toBe("blob:white");
    expect(shownPreviewUrl(undefined, null)).toBeNull();
  });

  it("changes the cache key when the colour changes", () => {
    const base = { productTypeId: 54, panelId: "front", drawId: "d1", petArtwork: "", nonce: 0 };
    expect(cataloguePreviewCacheKey({ ...base, color: "Black" }))
      .not.toBe(cataloguePreviewCacheKey({ ...base, color: "White" }));
  });
});
