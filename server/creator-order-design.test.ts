import { describe, expect, it } from "vitest";
import {
  designFieldsFromLineProperties,
  designTitleFromArtStyle,
  designTitleFromStoredState,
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
});
