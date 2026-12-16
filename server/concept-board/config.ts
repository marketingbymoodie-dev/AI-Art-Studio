/**
 * Concept Board model/quality resolution.
 * Env (Railway) gives the defaults; the per-brand picker row overrides them.
 * The key is read only through readCredential() at render time — never here.
 */
import {
  conceptBoardEstimates,
  conceptBoardModelOptions,
  normalizeConceptBoardQuality,
  type ConceptBoardModelOption,
  type ConceptBoardQuality,
} from "@shared/conceptBoard";
import { CREDENTIALS, type CredentialRef, type ImageRenderer } from "../generation-providers";

export const CONCEPT_BOARD_CREDENTIAL: CredentialRef = CREDENTIALS["openai:concept-board"];

export type ConceptBoardEnv = {
  model?: string | null;
  quality?: string | null;
  pricingPerM?: string | null;
  keyConfigured: boolean;
};

export function readConceptBoardEnv(env: Record<string, string | undefined> = process.env): ConceptBoardEnv {
  return {
    model: env.CONCEPT_BOARD_IMAGE_MODEL ?? null,
    quality: env.CONCEPT_BOARD_IMAGE_QUALITY ?? null,
    pricingPerM: env.CONCEPT_BOARD_IMAGE_PRICING_PER_M ?? null,
    keyConfigured: Boolean(String(env[CONCEPT_BOARD_CREDENTIAL.credentialKey] || "").trim()),
  };
}

export type ResolvedBoardRender = {
  model: string | null;
  quality: ConceptBoardQuality;
  modelSource: "board" | "env" | "none";
  qualitySource: "board" | "env" | "default";
  models: ConceptBoardModelOption[];
  estimates: Record<string, number | null>;
};

export function resolveBoardRender(
  stored: { model?: string | null; quality?: string | null } | null,
  env: ConceptBoardEnv,
): ResolvedBoardRender {
  const models = conceptBoardModelOptions({ model: env.model, pricingPerM: env.pricingPerM });
  const storedModel = String(stored?.model || "").trim();
  const envModel = String(env.model || "").trim();
  let model: string | null = null;
  let modelSource: ResolvedBoardRender["modelSource"] = "none";
  if (storedModel && models.some((option) => option.id === storedModel)) {
    model = storedModel;
    modelSource = "board";
  } else if (envModel) {
    model = envModel;
    modelSource = "env";
  }
  const storedQuality = normalizeConceptBoardQuality(stored?.quality);
  const envQuality = normalizeConceptBoardQuality(env.quality);
  const quality = storedQuality ?? envQuality ?? "low";
  const qualitySource = storedQuality ? "board" : envQuality ? "env" : "default";
  return { model, quality, modelSource, qualitySource, models, estimates: conceptBoardEstimates(models) };
}

export class ConceptBoardConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConceptBoardConfigError";
  }
}

/** The renderer handed to renderOpenAIImage(). Throws naming the missing variable. */
export function boardRenderer(resolved: ResolvedBoardRender, env: ConceptBoardEnv): ImageRenderer {
  if (!env.keyConfigured) {
    throw new ConceptBoardConfigError(`${CONCEPT_BOARD_CREDENTIAL.credentialKey} is not set on this Railway service.`);
  }
  if (!resolved.model) {
    throw new ConceptBoardConfigError("No model: set CONCEPT_BOARD_IMAGE_MODEL in Railway or pick a model on the board.");
  }
  const option = resolved.models.find((row) => row.id === resolved.model);
  return {
    id: `concept-board:${resolved.model}`,
    provider: "openai",
    model: resolved.model,
    quality: resolved.quality,
    // Zero pricing means "unknown": estimateOpenAIImageCostUsd would return 0, so render.ts nulls it.
    pricing: option?.pricing ?? { textInPerM: 0, imageInPerM: 0, outputPerM: 0 },
  };
}
