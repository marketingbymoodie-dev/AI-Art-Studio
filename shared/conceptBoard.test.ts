import { describe, expect, it } from "vitest";
import {
  CONCEPT_BOARD_MAX_PER_LINE,
  HIT_RATE_K,
  blendHitRate,
  blendWeight,
  compareLettering,
  conceptBoardModelOptions,
  conceptNumbersLabel,
  estimateConceptCostUsd,
  formatCents,
  formatSlug,
  formatTrackPoints,
  negativePhrasing,
  nicheHitRate,
  parseFeedbackLine,
  parsePricingPerM,
  rankTestFirst,
  reasonLineProblems,
  spellOut,
  type FormatHitRate,
} from "./conceptBoard";

function rate(over: Partial<FormatHitRate> & { formatId: string }): FormatHitRate {
  return {
    nicheHits: 0, nicheObserved: 0, nicheRate: null,
    ownMade: 0, ownHits: 0, ownRate: null,
    approvalRate: null, approvalCount: 0,
    blendWeight: 0, blendedRate: null,
    ...over,
  };
}

describe("hit rate by format: niche start blending into own data", () => {
  it("zero own designs is a pure niche prior; K own designs weigh equally; 40 leaves niche at 20%", () => {
    expect(blendWeight(0)).toBe(0);
    expect(blendWeight(HIT_RATE_K)).toBeCloseTo(0.5);
    expect(blendWeight(40)).toBeCloseTo(0.8);
    expect(blendHitRate({ nicheRate: 0.4, ownRate: null, ownMade: 0 })).toEqual({ weight: 0, rate: 0.4 });
    expect(blendHitRate({ nicheRate: 0.4, ownRate: 0.2, ownMade: 10 }).rate).toBeCloseTo(0.3);
    expect(blendHitRate({ nicheRate: null, ownRate: 0.2, ownMade: 3 }).rate).toBe(0.2);
    expect(blendHitRate({ nicheRate: null, ownRate: null, ownMade: 0 }).rate).toBeNull();
  });

  it("niche rate is a smoothed share of observed best sellers", () => {
    expect(nicheHitRate(0, 0, 5)).toBeNull();
    expect(nicheHitRate(30, 90, 10)!).toBeCloseTo(31 / 100);
  });

  it("track-record points: best format 30, one hit at a third, unknown formats stay neutral at 15", () => {
    const points = formatTrackPoints([
      rate({ formatId: "review", nicheHits: 30, nicheObserved: 90, blendedRate: 0.33 }),
      rate({ formatId: "label", nicheHits: 15, nicheObserved: 90, blendedRate: 0.165 }),
      rate({ formatId: "one-hit", nicheHits: 1, nicheObserved: 90, blendedRate: 0.33 }),
      rate({ formatId: "unknown" }),
    ]);
    expect(points.get("review")).toBe(30);
    expect(points.get("label")).toBe(15);
    expect(points.get("one-hit")).toBe(10);
    expect(points.get("unknown")).toBe(15);
  });

  it("slugs format names", () => {
    expect(formatSlug("Fake one-star review")).toBe("fake-one-star-review");
    expect(formatSlug("Pet’s scheming freeze-frame!")).toBe("pets-scheming-freeze-frame");
  });
});

describe("letter-by-letter lettering check", () => {
  it("exactWords is the source of truth: the operator's AU spelling passes, the US respelling fails", () => {
    expect(compareLettering("Unravelling", "UNRAVELLING").pass).toBe(true);
    const verdict = compareLettering("Unravelling", "Unraveling");
    expect(verdict.pass).toBe(false);
    expect(verdict.missing).toEqual(["unravelling"]);
    expect(verdict.extra).toEqual(["unraveling"]);
  });

  it("ignores case, quote style and dash variants; catches missing and extra words", () => {
    expect(compareLettering("Not today, Karen", "NOT TODAY KAREN").pass).toBe(true);
    expect(compareLettering("Don’t Ask", "DON'T ASK").pass).toBe(true);
    expect(compareLettering("Ten–Minute Walk", "ten-minute walk").pass).toBe(true);
    expect(compareLettering("Bone Duty", "Bone").missing).toEqual(["duty"]);
    expect(compareLettering("Bone Duty", "Bone Duty Now").extra).toEqual(["now"]);
    expect(compareLettering("", "").pass).toBe(true);
    expect(compareLettering("", "STRAY").pass).toBe(false);
  });

  it("a misspelled in-drawing label fails even when the main line is right", () => {
    expect(compareLettering("Bone Duty", "BONE DUTY", ["TRIAL MIX"]).pass).toBe(false);
  });

  it("spells a word out letter by letter for the redo prompt", () => {
    expect(spellOut("Unravelling")).toBe("UNRAVELLING = U-N-R-A-V-E-L-L-I-N-G");
  });
});

describe("positive-only prompt lint", () => {
  it("flags the banned words and passes positive text", () => {
    expect(negativePhrasing("The dog sits on the bed. Do not draw a moon, never add hearts, avoid clutter, a scene without people.")).toEqual(["do not", "never", "avoid", "without"]);
    expect(negativePhrasing("Don't add a collar")).toEqual(["don't"]);
    expect(negativePhrasing("The bed is empty; the person is gone. There is no text anywhere.")).toEqual([]);
  });
});

describe("reason line and Test these first", () => {
  it("rejects numbers, length and scorer shorthand", () => {
    expect(reasonLineProblems("Built on your best-selling joke format, with an animal your competitors sell well.")).toEqual([]);
    expect(reasonLineProblems("3 of top 30 use this format")).toContain("contains a number");
    expect(reasonLineProblems("Unproven subject")).toContain("scorer shorthand");
    expect(reasonLineProblems("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen")).toContain("over 16 words");
  });

  it("one per format, rights-flagged and filler never make the list, duds and dropped excluded", () => {
    const rows = [
      { id: "a", status: "working" as const, score: 91, formatId: "review", saying: "real" as const, rights: null },
      { id: "b", status: "approved" as const, score: 88, formatId: "review", saying: "real" as const, rights: null },
      { id: "c", status: "working" as const, score: 85, formatId: "label", saying: "stretch" as const, rights: { flag: true, reasons: ["real brand"] } },
      { id: "d", status: "working" as const, score: 80, formatId: "label", saying: "filler" as const, rights: null },
      { id: "e", status: "working" as const, score: 70, formatId: "label", saying: "none" as const, rights: null },
      { id: "f", status: "dud" as const, score: 99, formatId: "scene", saying: "none" as const, rights: null },
      { id: "g", status: "dropped" as const, score: 99, formatId: "scene", saying: "none" as const, rights: null },
      { id: "h", status: "working" as const, score: 60, formatId: "scene", saying: "none" as const, rights: { flag: true, reasons: [], clearedAt: "2026-12-07" } },
    ];
    const ranked = rankTestFirst(rows);
    expect(ranked.picks.map((row) => row.id)).toEqual(["a", "e", "h"]);
    expect(ranked.alsoStrong.map((row) => row.id)).toEqual(["b"]);
  });
});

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
