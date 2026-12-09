/**
 * Cheap thumbnail render for the Concept Board.
 * Same Petposterous apparel prompt the premium path composes, sent to the
 * board's model on the board's own OpenAI key. The transparent PNG the model
 * returns is stored untouched in the mockup-library bucket (durable Supabase
 * storage, not Railway disk) next to a 512px webp for the grid.
 */
import { randomUUID } from "crypto";
import sharp from "sharp";
import { CONCEPT_BOARD_THUMB_PX, type ConceptBoardBrief, type ConceptBoardPromptShape } from "@shared/conceptBoard";
import { catalogueReferenceInstruction } from "@shared/catalogueConcept";
import { referenceImageDataUrl } from "./reference";
import { PETPOSTEROUS_PACK_SLUG, PETPOSTEROUS_PROFILE_KEY } from "@shared/packs/petposterous";
import { PETPOSTEROUS_VISUAL_SYSTEMS } from "@shared/petposterousCreative";
import { assembleCatalogueConceptPrompt, liveApparelGenerationModel } from "../catalogue-concept";
import { recordGenerationEvent } from "../generation-events";
import { readCredential, type ImageRenderer } from "../generation-providers";
import { writeLibraryObject } from "../mockup-library-store";
import { estimateOpenAIImageCostUsd, ProviderRequestError, renderOpenAIImage, type OpenAIImageUsage } from "../openai-image-client";
import { CONCEPT_BOARD_CREDENTIAL } from "./config";

export type CheapRenderResult = {
  artworkPath: string;
  thumbPath: string;
  size: string;
  transparent: boolean;
  usage: OpenAIImageUsage | null;
  costUsd: number | null;
  durationMs: number;
  png: Buffer;
};

export type CheapRenderArgs = {
  brand: string;
  brief: ConceptBoardBrief;
  renderer: ImageRenderer;
  /** For the edit lever: the target thumbnail's PNG. Not set when referenceImages is. */
  referencePng?: Buffer | null;
  /** Own-design JPEGs that supply a kept part, in the order the writer names them. */
  referenceImages?: Buffer[] | null;
  /** Which image supplies which part. Replaces the edit lever's "starting image" line. */
  referenceNote?: string | null;
  /** Spelled-out change for an edit, folded into the prompt. */
  editNote?: string | null;
  /** Craft-check redo: the exact words spelled out letter by letter. */
  letterNote?: string | null;
  /** house (default, shared Petposterous prompt) | structured (five-line board-only prompt). */
  promptShape?: ConceptBoardPromptShape | null;
};

function brandFolder(brand: string): string {
  return brand.replace(/\.myshopify\.com$/, "").replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "brand";
}

/**
 * Board-only five-line prompt (Heckman shape). Never used by the premium path:
 * reference role → subject → ink/colour → exact text → flat artwork alone.
 * Positive statements only; the text line is the whole lettering instruction.
 */
export function structuredBoardPrompt(brief: ConceptBoardBrief, withReference: boolean, editNote?: string | null, referenceNote?: string | null): string {
  const look = PETPOSTEROUS_VISUAL_SYSTEMS.find((system) => system.id === brief.look);
  const ink = brief.garment === "dark"
    ? "Pale, high-contrast ink that reads on a dark shirt; two or three flat colours."
    : "Deep, high-contrast ink that reads on a light shirt; two or three flat colours.";
  const lines = [
    referenceNote?.trim()
      ? referenceNote.trim()
      : withReference
        ? "Use the attached image as the style guide for line, palette and finish, and keep its composition where the change below allows."
        : `Style: ${look?.prompt || look?.label || brief.look}.`,
    `Subject: ${brief.concept}${editNote ? ` Change applied: ${editNote}` : ""}`,
    ink,
    brief.exactWords
      ? `Text reads exactly: "${brief.exactWords}". Spell every word exactly as given.`
      : "There is no text anywhere in the design.",
    "Flat print artwork alone on a plain solid background.",
  ];
  return lines.join("\n");
}

/** The composed prompt for a brief: house (shared Petposterous) or structured (board-only), plus the craft-check redo note. */
export async function boardPrompt(
  brief: ConceptBoardBrief,
  withReference: boolean,
  editNote?: string | null,
  options: { letterNote?: string | null; promptShape?: ConceptBoardPromptShape | null; referenceNote?: string | null } = {},
): Promise<string> {
  const base = options.promptShape === "structured"
    ? structuredBoardPrompt(brief, withReference, editNote, options.referenceNote)
    : await housePrompt(brief, withReference, editNote, options.referenceNote);
  return options.letterNote ? `${base}\n\n${options.letterNote}` : base;
}

async function housePrompt(brief: ConceptBoardBrief, withReference: boolean, editNote?: string | null, referenceNote?: string | null): Promise<string> {
  const generationModel = await liveApparelGenerationModel();
  const concept = editNote ? `${brief.concept}\nCHANGE REQUESTED: ${editNote}` : brief.concept;
  const assembled = assembleCatalogueConceptPrompt(
    {
      concept: concept.slice(0, 600),
      species: brief.species,
      humor: brief.humor,
      look: brief.look,
      wordsMode: brief.exactWords ? "exact" : "none",
      exactWords: brief.exactWords,
      garment: brief.garment,
      aspect: brief.aspect,
      draws: 1,
      referenceUse: null,
      referenceImages: [],
    },
    generationModel,
  );
  if (referenceNote?.trim()) return `${assembled.prompt}\n\n${referenceNote.trim()}`;
  if (!withReference) return assembled.prompt;
  return `${assembled.prompt}\n\n${catalogueReferenceInstruction("starting", 1)}`;
}

export function pricingKnown(renderer: ImageRenderer): boolean {
  const p = renderer.pricing;
  return p.textInPerM > 0 || p.imageInPerM > 0 || p.outputPerM > 0;
}

export async function renderCheapThumbnail(args: CheapRenderArgs): Promise<CheapRenderResult> {
  const apiKey = await readCredential(CONCEPT_BOARD_CREDENTIAL);
  const images = (args.referenceImages ?? []).filter((buf) => buf?.length);
  const references = images.length
    ? images.map(referenceImageDataUrl)
    : args.referencePng?.length
      ? [referenceImageDataUrl(args.referencePng)]
      : [];
  const prompt = await boardPrompt(args.brief, references.length > 0, args.editNote, {
    letterNote: args.letterNote,
    promptShape: args.promptShape,
    referenceNote: args.referenceNote,
  });
  const started = Date.now();
  let result: Awaited<ReturnType<typeof renderOpenAIImage>>;
  let transparent = true;
  const common = {
    apiKey,
    credential: CONCEPT_BOARD_CREDENTIAL,
    renderer: args.renderer,
    prompt,
    aspectRatio: args.brief.aspect,
    references,
  };
  try {
    result = await renderOpenAIImage({ ...common, background: "transparent" });
  } catch (err) {
    if (err instanceof ProviderRequestError && err.category === "transparency_rejected") {
      // This model has no background parameter. Thumbnails are for judging ideas; opaque is fine.
      transparent = false;
      try {
        result = await renderOpenAIImage({ ...common, background: "opaque" });
      } catch (inner) {
        void recordFailure(args, started, inner);
        throw inner;
      }
    } else {
      void recordFailure(args, started, err);
      throw err;
    }
  }
  const png = Buffer.from(result.data, "base64");
  if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50) throw new Error("The model did not return a PNG.");
  const id = randomUUID();
  const folder = brandFolder(args.brand);
  const artworkPath = `concept-board/${folder}/${id}.png`;
  const thumbPath = `concept-board/${folder}/${id}-thumb.webp`;
  const thumb = await sharp(png)
    .resize({ width: CONCEPT_BOARD_THUMB_PX, height: CONCEPT_BOARD_THUMB_PX, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
  await writeLibraryObject(artworkPath, png, "image/png");
  await writeLibraryObject(thumbPath, thumb, "image/webp");
  const costUsd = pricingKnown(args.renderer) ? estimateOpenAIImageCostUsd(result.usage, args.renderer) : null;
  const durationMs = Date.now() - started;
  void recordGenerationEvent(
    {
      kind: "image",
      route: "concept-board",
      shopDomain: args.brand,
      experienceProfile: PETPOSTEROUS_PROFILE_KEY,
      stylePack: PETPOSTEROUS_PACK_SLUG,
      productFamily: "apparel",
      visualSystem: args.brief.look,
    },
    {
      success: true,
      durationMs,
      meta: {
        provider: "openai",
        credentialRefId: CONCEPT_BOARD_CREDENTIAL.id,
        credentialScope: CONCEPT_BOARD_CREDENTIAL.scope,
        model: args.renderer.model,
        quality: args.renderer.quality,
        size: result.size,
        attempts: transparent ? 1 : 2,
        durationMs: result.durationMs,
        transparent,
        transparentFraction: null,
        usage: result.usage,
        estimatedCostUsd: costUsd,
        providerRequestId: result.requestId,
        providerMime: "image/png",
      },
    },
  );
  return { artworkPath, thumbPath, size: result.size, transparent, usage: result.usage, costUsd, durationMs, png };
}

async function recordFailure(args: CheapRenderArgs, started: number, err: unknown): Promise<void> {
  await recordGenerationEvent(
    {
      kind: "image",
      route: "concept-board",
      shopDomain: args.brand,
      experienceProfile: PETPOSTEROUS_PROFILE_KEY,
      stylePack: PETPOSTEROUS_PACK_SLUG,
      productFamily: "apparel",
      visualSystem: args.brief.look,
    },
    {
      success: false,
      durationMs: Date.now() - started,
      error: err,
      meta: {
        provider: "openai",
        credentialRefId: CONCEPT_BOARD_CREDENTIAL.id,
        credentialScope: CONCEPT_BOARD_CREDENTIAL.scope,
        model: args.renderer.model,
        quality: args.renderer.quality,
        size: "",
        attempts: 1,
        durationMs: Date.now() - started,
        transparent: null,
        transparentFraction: null,
        usage: null,
        estimatedCostUsd: null,
        providerRequestId: err instanceof ProviderRequestError ? err.requestId : null,
        providerMime: null,
      },
    },
  );
}
