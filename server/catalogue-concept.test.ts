import { describe, expect, it } from "vitest";
import { PETPOSTEROUS_STYLES } from "@shared/packs/petposterous";
import { selectRenderer } from "./generation-providers";
import { compressPrompt } from "./replit_integrations/image/client";
import { assembleCatalogueConceptPrompt, catalogueApparelPlan, catalogueConceptEstimateUsd, conceptTagsFromVision, parseCatalogueConceptInput } from "./catalogue-concept";
import { CATALOGUE_REFERENCE_IMAGE_TOKENS } from "@shared/catalogueConcept";
import { recipeGaps, type ApprovalRecipe } from "./catalogue-approval";
import { promoteRefusals } from "@shared/flywheelPromote";

const input = {
  concept: "The dog has taken the whole bed and left the person on the edge.",
  species: "dog",
  humor: "dry",
  look: "editorial-deadpan",
  wordsMode: "exact" as const,
  exactWords: "I LIVE HERE",
  garment: "dark" as const,
  aspect: "3:4",
  draws: 1,
};

describe("catalogue concept apparel plan", () => {
  it("resolves Petposterous apparel to the dedicated transparent OpenAI renderer, not the escalation model", () => {
    const seed = PETPOSTEROUS_STYLES[0]?.generationModel ?? null;
    const { path } = catalogueApparelPlan(seed);
    const renderer = selectRenderer(path);
    expect(path.kind).toBe("direct-openai");
    expect(path.background).toBe("transparent");
    expect(path.credential.id).toBe("openai:petposterous");
    expect(renderer.id).toBe("openai-flare");
    expect(renderer.model).toBe("gpt-image-2.5-flare");
    expect(path.escalation?.model).toBe("gpt-image-2.5-sunburst");
    expect(selectRenderer(path, { escalate: true }).model).toBe("gpt-image-2.5-sunburst");
  });

  it("assembles the pack prompt the model receives", () => {
    const seed = PETPOSTEROUS_STYLES[0]?.generationModel ?? null;
    const assembled = assembleCatalogueConceptPrompt(input, seed);
    expect(assembled.model).toBe("gpt-image-2.5-flare");
    expect(assembled.prompt).toContain("PETPOSTEROUS CREATIVE DIRECTION");
    expect(assembled.prompt).toContain("CONCEPT: The dog has taken the whole bed");
    expect(assembled.prompt).toContain("a dog");
    expect(assembled.prompt).toContain("HUMOUR: dry");
    expect(assembled.prompt).toContain("LOOK — DEADPAN");
    expect(assembled.prompt).toContain("PRODUCT RENDERER — APPAREL");
    expect(assembled.prompt).toContain("GARMENT COLOUR: printed on a dark garment");
    expect(assembled.prompt).toContain('EXACTLY as written, verbatim');
    expect(assembled.prompt).toContain("I LIVE HERE");
    expect(assembled.prompt).not.toContain("#FF00FF");
    expect(assembled.prompt).not.toContain("RELATIONSHIP:");
    expect(assembled.prompt).not.toContain("REFERENCE USE");
    const again = compressPrompt(assembled.prompt, true, false, null, false, "3:4", false, true, true, true);
    expect(again).toBe(assembled.prompt);
  });

  it("rejects a fifth draw and a humour that is a concept framework", () => {
    expect(() => parseCatalogueConceptInput({ ...input, draws: 5 })).toThrow(/1 to 4/);
    expect(() => parseCatalogueConceptInput({ ...input, humor: "pp-sleep-warfare" })).toThrow(/humour/i);
  });

  it("keeps a text-only draw unchanged and folds a reference into the prompt and the quote", () => {
    expect(parseCatalogueConceptInput(input).referenceImages).toEqual([]);
    expect(parseCatalogueConceptInput(input).referenceUse).toBeNull();
    const png = "data:image/png;base64,aaaa";
    expect(() => parseCatalogueConceptInput({ ...input, referenceImages: [png, png, png, png], referenceUse: "style" })).toThrow(/3/);
    expect(() => parseCatalogueConceptInput({ ...input, referenceImages: [png] })).toThrow(/how to use/);
    expect(parseCatalogueConceptInput({ ...input, referenceImages: [png], referenceUse: "starting" }).referenceUse).toBe("starting");

    const seed = PETPOSTEROUS_STYLES[0]?.generationModel ?? null;
    const plain = assembleCatalogueConceptPrompt(input, seed);
    const withRef = assembleCatalogueConceptPrompt({ ...input, referenceUse: "composition", referenceImages: [png] }, seed);
    expect(withRef.prompt).toContain("REFERENCE USE — MATCH COMPOSITION");
    expect(withRef.prompt).toContain("Image 1: merchant reference.");
    expect(withRef.prompt).not.toContain(png);
    const textOnly = catalogueConceptEstimateUsd(plain.prompt, plain.path, 0);
    const quoted = catalogueConceptEstimateUsd(plain.prompt, plain.path, 1);
    const withImage = catalogueConceptEstimateUsd(withRef.prompt, withRef.path, 1);
    expect(quoted - textOnly).toBeCloseTo((CATALOGUE_REFERENCE_IMAGE_TOKENS * plain.path.renderer.pricing.imageInPerM) / 1_000_000, 6);
    expect(withImage - textOnly).toBeGreaterThan(0.008192);
    expect(withImage - textOnly).toBeLessThan(0.01);
  });
});

const promoteReady = {
  printFilePath: "candidates/bed/print.png",
  panelId: "Mockup_01",
  productTypeName: "Unisex Softstyle T-Shirt",
  tickedColours: ["White"],
  panelColours: ["White"],
  storedMockupColours: ["White"],
  title: "I live here",
  description: "The dog took the bed.",
  artStyle: "retro-character",
  species: "boxer dog",
  humourOperator: "pp-sleep-warfare",
  shippingRefusal: null,
  metaobjectRefusal: null,
  publishNow: false,
  capMessage: null,
  missingPrices: [] as string[],
  deferApprovalArtifacts: true,
};

function conceptRecipe(tags: ReturnType<typeof conceptTagsFromVision>): ApprovalRecipe {
  return {
    candidateId: "aa1b262b-68ad-4762-82dc-e539cf6b08bf",
    panelId: "Mockup_01",
    selectedColors: [{ name: "White", hex: "FFFFFF" }],
    artStyle: tags.artStyle,
    species: tags.species,
    humourOperator: tags.humourOperator,
    punchline: tags.punchline,
    behaviour: "",
    funnyTruth: tags.funnyTruth,
    deviceText: tags.deviceText,
    deviceStructure: "",
    darknessLevel: 0,
    title: tags.punchline,
  };
}

describe("concept vision tags", () => {
  it("is promotable after vision tagging without the flywheel writer fields", () => {
    const tags = conceptTagsFromVision({ species: "boxer dog", exactWords: "" }, {
      style: "retro-character",
      humourOperator: "pp-sleep-warfare",
      truth: "The dog stays in the ring.",
      device: "The dog is drawn flat.",
      exactWording: "I LIVE HERE",
      lowConfidence: { style: false, humourOperator: false },
      costUsd: 0.01,
      model: "claude-sonnet-4-6",
    });
    expect(recipeGaps(conceptRecipe(tags), "catalogue-concept")).toEqual([]);
    const reasons = promoteRefusals({
      ...promoteReady,
      artStyle: tags.artStyle,
      species: tags.species,
      humourOperator: tags.humourOperator,
    });
    expect(reasons).toEqual([]);
  });

  it("still refuses promote when vision returns nothing", () => {
    const tags = conceptTagsFromVision({ species: "boxer dog", exactWords: "" }, null);
    expect(tags.artStyle).toBe("");
    expect(tags.humourOperator).toBe("");
    expect(tags.vision).toBeNull();
    const reasons = promoteRefusals({
      ...promoteReady,
      artStyle: tags.artStyle,
      species: tags.species,
      humourOperator: tags.humourOperator,
    });
    expect(reasons.join(" ")).toContain("Promote does not invent tags.");
  });
});
