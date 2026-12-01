/** One image from the catalogue concept studio. Draw 1 is the candidate artwork. */
export type CatalogueConceptDraw = {
  id: string;
  artworkPath: string;
  prompt: string;
  model: string;
  /** Text-input quote from the sent prompt, plus reference-image tokens when any were sent. */
  estimatedCostUsd: number | null;
  /** Provider usage total, plus background removal when that step ran. Null when the provider did not return usage and nothing else was billed. */
  actualCostUsd: number | null;
  /** Set only when a reference image was sent. */
  backgroundMethod?: "model" | "removed";
  removalCostUsd?: number | null;
  createdAt: string;
};

/** How the reference images are used. Folded into the prompt in this order. */
export const CATALOGUE_REFERENCE_USES = [
  { id: "style", label: "Match style" },
  { id: "composition", label: "Match composition/pose" },
  { id: "starting", label: "Use as starting image" },
] as const;

export type CatalogueReferenceUse = (typeof CATALOGUE_REFERENCE_USES)[number]["id"];

/** gpt-image-2.5-flare accepts 16 images on an edit. The panel keeps three. */
export const CATALOGUE_CONCEPT_MAX_REFERENCES = 3;

/**
 * Quote for one reference image at about 1024×1024.
 * The provider's image_tokens on the actual bill replace this.
 */
export const CATALOGUE_REFERENCE_IMAGE_TOKENS = 1024;

export function catalogueReferenceInstruction(use: CatalogueReferenceUse, count: number): string {
  const lines = [`REFERENCE IMAGES (${count}, in order):`];
  for (let index = 1; index <= count; index++) lines.push(`Image ${index}: merchant reference.`);
  if (use === "style") {
    lines.push("REFERENCE USE — MATCH STYLE: The reference images are style samples only. Match their line, colour, texture and rendering. Draw the concept as a new subject. Do not copy the reference subject, pose or layout.");
  } else if (use === "composition") {
    lines.push("REFERENCE USE — MATCH COMPOSITION: Keep the pose, framing and layout of the reference images. Replace the subject and wording with the concept. Do not copy unrelated scenery.");
  } else {
    lines.push("REFERENCE USE — STARTING IMAGE: Edit the reference. Keep its subject and composition, and change only what the concept asks for. Do not invent a second scene.");
  }
  lines.push("Return one print-ready design on a transparent background. No mockup, no shirt, and no scene behind the art.");
  return lines.join("\n");
}

/** Saved on design_candidates.generation. Imported PNGs leave the column null. */
export type CatalogueConceptGeneration = {
  concept: string;
  species: string;
  humor: string;
  look: string;
  wordsMode: "none" | "exact";
  exactWords: string;
  garment: "light" | "dark";
  aspect: string;
  referenceUse?: CatalogueReferenceUse | null;
  referencePaths?: string[];
  /** Signed for the open candidate. Not stored. */
  referenceUrls?: string[];
  /** Vision suggestions for the latest draw. Unsure style or humour is left blank. */
  vision?: {
    lowConfidence: { style: boolean; humourOperator: boolean };
    costUsd: number | null;
    model: string;
  } | null;
  draws: CatalogueConceptDraw[];
};

export const CATALOGUE_CONCEPT_ASPECTS = ["3:4", "1:1", "4:5", "2:3", "4:3"] as const;

export function parseCatalogueConceptGeneration(value: unknown): CatalogueConceptGeneration | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<CatalogueConceptGeneration>;
  if (typeof row.concept !== "string" || !row.concept.trim()) return null;
  const draws = Array.isArray(row.draws)
    ? row.draws.filter((draw): draw is CatalogueConceptDraw => {
        if (!draw || typeof draw !== "object") return false;
        const item = draw as CatalogueConceptDraw;
        return typeof item.id === "string" && typeof item.artworkPath === "string" && typeof item.prompt === "string";
      })
    : [];
  return {
    concept: row.concept,
    species: typeof row.species === "string" ? row.species : "",
    humor: typeof row.humor === "string" ? row.humor : "",
    look: typeof row.look === "string" ? row.look : "",
    wordsMode: row.wordsMode === "exact" ? "exact" : "none",
    exactWords: typeof row.exactWords === "string" ? row.exactWords : "",
    garment: row.garment === "dark" ? "dark" : "light",
    aspect: typeof row.aspect === "string" ? row.aspect : "3:4",
    ...(row.referenceUse === "style" || row.referenceUse === "composition" || row.referenceUse === "starting"
      ? { referenceUse: row.referenceUse }
      : {}),
    ...(Array.isArray(row.referencePaths)
      ? { referencePaths: row.referencePaths.filter((path): path is string => typeof path === "string" && path.length > 0) }
      : {}),
    ...catalogueConceptVision(row.vision),
    draws,
  };
}

function catalogueConceptVision(value: CatalogueConceptGeneration["vision"]): { vision: NonNullable<CatalogueConceptGeneration["vision"]> } | Record<string, never> {
  if (!value || typeof value !== "object") return {};
  const confidence = value.lowConfidence;
  if (!confidence || typeof confidence !== "object") return {};
  return {
    vision: {
      lowConfidence: {
        style: confidence.style === true,
        humourOperator: confidence.humourOperator === true,
      },
      costUsd: typeof value.costUsd === "number" ? value.costUsd : null,
      model: typeof value.model === "string" ? value.model : "",
    },
  };
}
