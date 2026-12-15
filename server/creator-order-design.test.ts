import { describe, expect, it } from "vitest";
import {
  catalogueLineTitle,
  designFieldsForRecordedLine,
  designFieldsFromLineProperties,
  designTitleFromArtStyle,
  designTitleFromStoredState,
  includeLineInDesignBreakdown,
  renderIdFromDesignState,
} from "./creator-order-design";

describe("creator order design", () => {
  it("reads the design title and mockup the cart already carries", () => {
    expect(
      designFieldsFromLineProperties({
        _design_id: "My Pet — Pen Ink",
        _appai_my_pet_render_id: "render-1",
        _mockup_url: "https://cdn.example/mockup.png",
      }),
    ).toEqual({
      designTitle: "My Pet — Pen Ink",
      mockupUrl: "https://cdn.example/mockup.png",
      myPetRenderId: "render-1",
    });
    expect(designFieldsFromLineProperties({ _mockup_url: "http://insecure/x.png" }).mockupUrl).toBeNull();
  });

  it("rebuilds a My Pet title from the generation snapshot", () => {
    expect(designTitleFromArtStyle("pen-ink")).toBe("My Pet — Pen Ink");
    expect(
      designTitleFromStoredState({
        source: "my-pet",
        artStyle: "pen-ink",
        renderId: "abc",
        punchline: "ignored when style is set",
      }),
    ).toBe("My Pet — Pen Ink");
    expect(renderIdFromDesignState({ renderId: "abc" })).toBe("abc");
    expect(designTitleFromStoredState({ source: "my-pet" })).toBe("My Pet");
  });

  it("names a catalogue line from the Shopify title and ignores a borrowed mockup", () => {
    expect(
      catalogueLineTitle({
        title: "Story Time Softstyle",
        variantTitle: "Military Green",
      }),
    ).toBe("Story Time Softstyle — Military Green");
    expect(
      catalogueLineTitle({ title: "Mug", variantTitle: "Default Title" }),
    ).toBe("Mug");
    expect(
      designFieldsForRecordedLine({
        props: { _mockup_url: "https://cdn.example/my-pet.png" },
        title: "Story Time Softstyle",
        variantTitle: "Military Green",
        variantImageUrl: "https://cdn.shopify.com/story-time.jpg",
      }),
    ).toEqual({
      designTitle: "Story Time Softstyle — Military Green",
      mockupUrl: "https://cdn.shopify.com/story-time.jpg",
      myPetRenderId: null,
    });
  });

  it("keeps the My Pet title and its own mockup", () => {
    expect(
      designFieldsForRecordedLine({
        props: {
          _design_id: "My Pet — Retro Character",
          _appai_my_pet_render_id: "render-9",
          _mockup_url: "https://cdn.example/retro.png",
        },
        title: "Softstyle Tee",
        variantTitle: "Black",
        variantImageUrl: "https://cdn.shopify.com/blank.jpg",
      }),
    ).toEqual({
      designTitle: "My Pet — Retro Character",
      mockupUrl: "https://cdn.example/retro.png",
      myPetRenderId: "render-9",
    });
  });

  it("drops the generation-fee line from the design breakdown", () => {
    expect(includeLineInDesignBreakdown({ payoutEligible: false })).toBe(false);
    expect(includeLineInDesignBreakdown({ payoutEligible: true })).toBe(true);
  });
});
