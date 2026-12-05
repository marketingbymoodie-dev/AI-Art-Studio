import { describe, expect, it } from "vitest";
import {
  CONCEPT_BOARD_MAX_PER_LINE,
  conceptBoardModelOptions,
  conceptNumbersLabel,
  estimateConceptCostUsd,
  formatCents,
  parseFeedbackLine,
  parsePricingPerM,
} from "./conceptBoard";

describe("concept board feedback parser", () => {
  it("107, ten more like it → range on 107 × 10", () => {
    expect(parseFeedbackLine("107, ten more like it")).toEqual({ lever: "range", targets: [107], count: 10, countExplicit: true });
  });

  it("remake 142 without the moons → edit 142", () => {
    expect(parseFeedbackLine("remake 142 without the moons")).toEqual({ lever: "edit", targets: [142], count: 1, countExplicit: false });
  });

  it("20 more pet-scheming scenes with a funny spin → new × 20, and 20 is not a concept number", () => {
    expect(parseFeedbackLine("20 more pet-scheming scenes with a funny spin")).toEqual({ lever: "new", targets: [], count: 20, countExplicit: true });
  });

  it("defaults, caps and ranges", () => {
    expect(parseFeedbackLine("dogs hiding evidence").count).toBe(10);
    expect(parseFeedbackLine("200 more cats").count).toBe(CONCEPT_BOARD_MAX_PER_LINE);
    expect(parseFeedbackLine("412-415, five more each").targets).toEqual([412, 413, 414, 415]);
    expect(parseFeedbackLine("#88 x3").lever).toBe("range");
    expect(parseFeedbackLine("#88 x3").count).toBe(3);
    expect(parseFeedbackLine("make 88 bigger")).toMatchObject({ lever: "edit", targets: [88], count: 1 });
  });
});

describe("concept board model options and estimates", () => {
  it("adds the env model with env pricing and marks it default", () => {
    const options = conceptBoardModelOptions({ model: "gpt-image-1-mini", pricingPerM: "2,2.5,8" });
    expect(options[0]).toEqual({ id: "gpt-image-1-mini", label: "gpt-image-1-mini", pricing: { textInPerM: 2, imageInPerM: 2.5, outputPerM: 8 }, envDefault: true });
    expect(options.some((option) => option.id === "gpt-image-2.5-flare")).toBe(true);
  });

  it("keeps a known env model in place and leaves pricing unknown without the env map", () => {
    const options = conceptBoardModelOptions({ model: "gpt-image-2" });
    expect(options.find((option) => option.id === "gpt-image-2")?.envDefault).toBe(true);
    expect(conceptBoardModelOptions({ model: "mystery-model" })[0].pricing).toBeNull();
    expect(parsePricingPerM("a,b,c")).toBeNull();
  });

  it("estimates low in the 1–2c band and medium in the 4–6c band for Flare", () => {
    const flare = conceptBoardModelOptions({}).find((option) => option.id === "gpt-image-2.5-flare")!;
    const low = estimateConceptCostUsd(flare, "low")!;
    const medium = estimateConceptCostUsd(flare, "medium")!;
    expect(low).toBeGreaterThan(0.01);
    expect(low).toBeLessThan(0.02);
    expect(medium).toBeGreaterThan(0.04);
    expect(medium).toBeLessThan(0.06);
    expect(estimateConceptCostUsd({ id: "x", label: "x", pricing: null }, "low")).toBeNull();
    expect(formatCents(null)).toBe("no estimate");
    expect(formatCents(0.0123)).toBe("~1.2c");
  });

  it("labels produced numbers as ranges", () => {
    expect(conceptNumbersLabel([412, 413, 414, 420, 421, 430])).toBe("412–414, 420–421, 430");
  });
});
