/**
 * Replicate image generation client
 *
 * Exports a single helper that returns base64 image data + mimeType, compatible
 * with the rest of the server that expects base64 image payloads.
 *
 * Required env:
 *   REPLICATE_API_TOKEN=...
 *
 * Optional env:
 *   REPLICATE_MODEL_VERSION=<version_hash> (defaults to nano-banana-pro)
 *
 * Notes:
 * - Replicate returns hosted image URLs; we fetch the image and convert to base64.
 * - We poll the prediction until it finishes.
 */

import { isOpaqueNativeOutput, measureTransparency } from "../../native-transparency";
import { CREDENTIALS, readCredential, selectRenderer, type GenerationPlan } from "../../generation-providers";
import {
  estimateOpenAIImageCostUsd,
  ProviderRequestError,
  renderOpenAIImage,
  type OpenAIImageUsage,
} from "../../openai-image-client";
import { cleanupNativeAlphaPng } from "../../native-alpha-cleanup";
import { estimateGoogleImageCostUsd, renderGoogleImage } from "../../google-image-client";
import { withDirectGeminiDecorRules } from "../../direct-gemini-decor";
import sharp from "sharp";

type ReplicatePrediction = {
  id: string;
  status: "starting" | "processing" | "succeeded" | "failed" | "canceled";
  output?: any;
  error?: any;
  /** Replicate includes `urls.get` on prediction create / poll — use for support-ticket audit links. */
  urls?: { get?: string; cancel?: string; stream?: string };
};

/** Operator DB key for the plan's Replicate ref first, then REPLICATE_API_TOKEN / REPLICATE_API_KEY. */
async function resolveReplicateToken(plan?: GenerationPlan | null): Promise<string> {
  const ref = plan?.credentials.replicate ?? CREDENTIALS["replicate:shared"];
  return readCredential(ref, {
    ...process.env,
    REPLICATE_API_TOKEN: process.env.REPLICATE_API_TOKEN || process.env.REPLICATE_API_KEY,
  });
}

function getReplicateModelVersion() {
  // Default to Nano Banana (standard version - faster and cheaper than Pro)
  // Version hash from: https://replicate.com/google/nano-banana
  return process.env.REPLICATE_MODEL_VERSION || "5bdc2c7cd642ae33611d8c33f79615f98ff02509ab8db9d8ec1cc6c36d378fba";
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url: string, init: RequestInit) {
  const res = await fetch(url, init);
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }

  if (!res.ok) {
    const requestId = res.headers.get("x-request-id") || json?.id || "unknown";
    console.error("[Replicate] API error response:", {
      status: res.status,
      statusText: res.statusText,
      requestId,
      body: JSON.stringify(json).substring(0, 2000),
      url: url.replace(/\/v1\/predictions\/.*/, "/v1/predictions/[redacted]"),
    });
    const msg =
      json?.detail ||
      json?.error ||
      json?.message ||
      `HTTP ${res.status} from ${url}`;
    throw new Error(`Replicate error (status=${res.status} reqId=${requestId}): ${msg}`);
  }
  return json;
}

function pickFirstImageUrl(output: any): string | null {
  if (!output) return null;
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const first = output.find((x) => typeof x === "string");
    return first || null;
  }
  if (typeof output === "object") {
    const maybe = (output.images || output.image) as any;
    if (typeof maybe === "string") return maybe;
    if (Array.isArray(maybe)) {
      const first = maybe.find((x) => typeof x === "string");
      return first || null;
    }
  }
  return null;
}

async function urlToBase64(
  url: string
): Promise<{ mimeType: string; data: string }> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download generated image: HTTP ${res.status}`);
  }
  const contentType = res.headers.get("content-type") || "image/png";
  const buf = Buffer.from(await res.arrayBuffer());
  return { mimeType: contentType, data: buf.toString("base64") };
}

import {
  buildDecorNoTextUnlessAskedShortConstraint,
  buildDecorTextSafeMarginShortConstraint,
  decorAllowsGeneratedText,
  styleAllowsGeneratedText,
  userPromptRequestsMonochrome,
} from "@shared/generationPromptHints";
import {
  countChromaHexMentions,
  dedupeConsecutiveParagraphs,
  LITERAL_TEXT_INSTRUCTION,
} from "@shared/promptLayers";
import {
  composeTransparentPrompt,
  estimatedGptImage2CostUsd,
  isGptImage2Model,
  logComposedPrompt,
  mapGptImage2AspectRatio,
  resolveGenerationQuality,
  type GenerationQuality,
} from "@shared/styleGeneration";

/** Pack generations (transparencyCheck "enforce"): opaque twice in a row. Never falls back to chroma. */
export class GptImage2OpaqueOutputError extends Error {
  code = "NATIVE_TRANSPARENCY_FAILED";
  constructor() {
    super("gpt-image-2 returned an opaque image twice; transparent artwork is required for this style.");
    this.name = "GptImage2OpaqueOutputError";
  }
}

export class GptImage2TransparentRejectedError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(
      `gpt-image-2 rejected background:transparent (HTTP ${status}). Do not fall back to chroma — switch to gpt-image-1.5.`,
    );
    this.name = "GptImage2TransparentRejectedError";
    this.status = status;
    this.body = body;
  }
}

export type GenerateImageParams = {
  prompt: string;
  aspectRatio?: string;
  inputImageUrl?: string | string[] | null;
  isApparel?: boolean;
  isAllOverPrint?: boolean;
  isPatternStyle?: boolean;
  userPrompt?: string | null;
  /** Tumbler/mug wrap — keep content away from edges. Not for framed art / wall decals. */
  cylindricalWrap?: boolean;
  generationModel?: string | null;
  generationQuality?: string | null;
  nativeTransparent?: boolean;
  /** Layered compose already applied the locked base — do not re-inject chroma. */
  layered?: boolean;
  /**
   * Style-pack compose (ComposeLayeredPromptResult.packLayered): exempt from the
   * 900-char tail cut so creative base + reference identity are never dropped.
   */
  packLayered?: boolean;
  /**
   * gpt-image-2 alpha check. "log" (default) only reports opaque output;
   * "enforce" retries once, then throws GptImage2OpaqueOutputError.
   * returnOpaque keeps that retry, then returns the opaque PNG instead of throwing.
   */
  transparencyCheck?: "log" | "enforce";
  returnOpaque?: boolean;
  /**
   * From resolveGenerationPlan(). Authoritative for the renderer: a direct /
   * replicate route renders there (transparent or opaque per the plan's
   * background); omitted or "legacy" keeps the existing model-driven Replicate
   * path unchanged.
   */
  generationPlan?: GenerationPlan;
  /** Opaque hashed end-user id for the provider's `user` field (direct OpenAI only). */
  endUserId?: string;
};

export type GenerationMeta = {
  provider: "openai" | "google" | "replicate";
  credentialRefId: string | null;
  credentialScope: "shared" | "dedicated" | null;
  model: string;
  quality: string | null;
  size: string | null;
  attempts: number;
  durationMs: number;
  transparent: boolean | null;
  transparentFraction: number | null;
  usage: OpenAIImageUsage | null;
  estimatedCostUsd: number | null;
  providerRequestId: string | null;
  /** MIME the provider returned (before any storage processing). */
  providerMime?: string | null;
};

export type GenerateImageResult = { mimeType: string; data: string; meta?: GenerationMeta };

// Map aspect ratio to Nano Banana Pro supported values
// Supported: "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"
function mapToSupportedAspectRatio(aspectRatio?: string): string {
  if (!aspectRatio) return "1:1";

  const [wStr, hStr] = aspectRatio.split(":");
  const w = Number(wStr);
  const h = Number(hStr);
  if (!w || !h || Number.isNaN(w) || Number.isNaN(h)) return "1:1";

  const ratio = w / h;

  // Map to closest supported aspect ratio
  if (ratio >= 2.1) return "21:9";
  if (ratio >= 1.65) return "16:9";
  if (ratio >= 1.4) return "3:2";
  if (ratio >= 1.2) return "4:3";
  if (ratio >= 1.1) return "5:4";
  if (ratio >= 0.9) return "1:1";
  if (ratio >= 0.75) return "4:5";
  if (ratio >= 0.65) return "3:4";
  if (ratio >= 0.55) return "2:3";
  return "9:16";
}

const PROMPT_MAX_LENGTH = 900;
/** Pack prompts are never cut; above this we only warn. */
const PACK_PROMPT_WARN_LENGTH = 6000;

/**
 * Strip the verbose canvas-requirements block injected by the route handler and
 * replace it with a compact version that fits the model's context window better.
 *
 * For AOP: strips the AOP block and prepends a compact chroma-key constraint.
 * For apparel: strips the verbose block and prepends a compact chroma-key constraint.
 * For non-apparel (wall art / decor): strips and prepends a compact full-bleed constraint.
 */
/**
 * Remove every verbose requirements block a route handler may have injected,
 * regardless of which product path built the prompt. Leaving any of them in
 * blows past PROMPT_MAX_LENGTH and the hard truncate then chops off the user's
 * description at the end (symptom: generations follow only the style, ignoring
 * what the user typed).
 */
function stripVerboseRequirementBlocks(raw: string): string {
  return raw
    .replace(
      /\n*MANDATORY IMAGE REQUIREMENTS FOR (?:ALL-OVER PRINT \(AOP\)(?: PATTERN)?|APPAREL PRINTING)[\s\S]*?(?==== ARTWORK DESCRIPTION|$)/,
      ""
    )
    .replace(/=== CRITICAL CANVAS REQUIREMENTS[\s\S]*?(?==== ARTWORK DESCRIPTION|=== IMAGE CONTENT|$)/, "")
    .replace(/=== IMAGE CONTENT REQUIREMENTS ===[\s\S]*?(?=\n\n|=== ARTWORK DESCRIPTION|$)/g, "")
    .replace(/=== ARTWORK DESCRIPTION ===\s*/g, "")
    .trim();
}

/** Old route/compress leftovers that must never ride along a layered compose. */
function stripLegacyLayeredInjectors(text: string): string {
  let out = text
    .replace(
      /Keep ALL text\/letters\/words at least \d+% of the canvas away from the TOP and BOTTOM edges, and at least 5% from the left and right edges \(outer \d+% top\/bottom bands must contain no text\)\. Background\/scene may still fill edge-to-edge\.\s*/gi,
      "",
    )
    .replace(
      /10\.\s*TEXT SAFE ZONE: Keep ALL text\/letters\/words inside the center[\s\S]*?Do not place words near the top or bottom edge\.\n?/gi,
      "",
    );
  if (out.includes(LITERAL_TEXT_INSTRUCTION)) {
    out = out
      .replace(/Do not add text unless the user explicitly requested it\.?\s*/gi, "")
      .replace(
        /Do NOT add any text(?:, letters, words, slogans, speech bubbles, or labels|, words, slogans, or labels)? unless the user explicitly requested them\.?\s*/gi,
        "",
      );
  }
  return out.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** Compact orientation lock that survives prompt compression (verbose ORIENTATION LOCK is stripped). */
export function buildDecorOrientationShortConstraint(aspectRatio?: string | null): string {
  const mapped = mapToSupportedAspectRatio(aspectRatio || undefined);
  const [w, h] = mapped.split(":").map(Number);
  if (!(w > 0 && h > 0)) return "";
  const ratio = w / h;
  if (ratio > 1.05) {
    return (
      "CANVAS IS LANDSCAPE (wider than tall). Fill the FULL width edge-to-edge. " +
      "Do NOT compose a tall/portrait poster panel. Do NOT leave white or empty bars on the left or right. "
    );
  }
  if (ratio < 0.95) {
    return (
      "CANVAS IS PORTRAIT (taller than wide). Fill the FULL height edge-to-edge. " +
      "Do NOT compose a wide landscape panel with empty bars on the top or bottom. "
    );
  }
  return "CANVAS IS SQUARE. Fill edge-to-edge with no blank margins. ";
}

export function compressPrompt(
  raw: string,
  isApparel: boolean,
  isAllOverPrint?: boolean,
  userPrompt?: string | null,
  isPatternStyle?: boolean,
  aspectRatio?: string | null,
  cylindricalWrap?: boolean,
  nativeTransparent?: boolean,
  layered?: boolean,
  packLayered?: boolean,
): string {
  const artworkMatch = raw.match(/=== ARTWORK DESCRIPTION ===\s*([\s\S]*)/);
  const artworkSection = artworkMatch?.[1]?.trim() || "";

  const monoHint = userPromptRequestsMonochrome(userPrompt)
    ? "Black/white/grey palette only — no green or other colors unless the user requested them. "
    : "";

  let compressed: string;

  if (layered) {
    // Compose already owns BASE + STYLE + SUB-STYLE + USER. Do not re-inject
    // chroma, transparent, 15% safe-area, or "don't add text" leftovers.
    let compressed = stripLegacyLayeredInjectors(
      dedupeConsecutiveParagraphs(stripVerboseRequirementBlocks(raw)),
    );
    if (monoHint) compressed = `${monoHint}${compressed}`;
    // Pack prompts are composed deliberately long (creative base, identity,
    // text rule…); the legacy tail cut would drop the head. Legacy unchanged.
    if (packLayered) {
      if (compressed.length > PACK_PROMPT_WARN_LENGTH) {
        console.warn(`[layered] pack prompt is ${compressed.length} chars (> ${PACK_PROMPT_WARN_LENGTH})`);
      }
      return compressed;
    }
    if (compressed.length > PROMPT_MAX_LENGTH) {
      compressed = compressed.slice(compressed.length - PROMPT_MAX_LENGTH);
    }
    return compressed;
  }

  if (isApparel && nativeTransparent) {
    compressed = composeTransparentPrompt(monoHint + stripVerboseRequirementBlocks(raw));
  } else if (isApparel && isAllOverPrint) {
    compressed = stripVerboseRequirementBlocks(raw);

    const shortAopConstraints = isPatternStyle
      ? monoHint +
        "Seamless tileable repeating pattern unit on SOLID HOT PINK (#FF00FF). " +
        "Must repeat seamlessly when tiled — NOT a single isolated centered icon. " +
        "Every pixel not part of the pattern must be exactly #FF00FF. " +
        "Do NOT use hot pink or magenta inside the pattern itself. " +
        "Clean hard edges, no rectangular frames. " +
        "Do NOT add text unless the user explicitly requested it. "
      : monoHint +
        "Isolated centered motif on a SOLID HOT PINK (#FF00FF) background. " +
        "Every pixel not part of the design must be exactly #FF00FF. " +
        "NO white mat, NO white rectangle, NO card behind subject — background must be pure #FF00FF to all four edges. " +
        "Do NOT use hot pink or magenta anywhere in the design itself. " +
        "Clean hard edges, no gradients into background, no rectangular frames. " +
        "Do NOT add any text, words, slogans, or labels unless the user explicitly requested them. ";
    compressed = shortAopConstraints + compressed;
  } else if (isApparel) {
    compressed = stripVerboseRequirementBlocks(raw);

    const shortApparelConstraints =
      monoHint +
      "Isolated centered graphic on a SOLID HOT PINK (#FF00FF) background. " +
      "Every pixel not part of the design must be exactly #FF00FF. " +
      "NO white mat, NO white rectangle, NO card behind subject — background must be pure #FF00FF to all four edges. " +
      "Do NOT use hot pink or magenta anywhere in the design itself. " +
      "Clean hard edges, no gradients into background, no outer glow or halos, no rectangular frames. " +
      "Do NOT add any text, words, slogans, or labels unless the user explicitly requested them. ";
    compressed = shortApparelConstraints + compressed;
  } else {
    compressed = stripVerboseRequirementBlocks(raw);

    // Verbose CRITICAL CANVAS / ORIENTATION LOCK blocks are stripped above — re-inject
    // a compact orientation rule from the requested aspect ratio so landscape framed
    // art and wall decals don't get portrait vignettes with white side bars.
    const orient = buildDecorOrientationShortConstraint(aspectRatio);
    // Full-bleed for paint/scene. Text only for Vintage Poster or explicit user ask —
    // otherwise Watercolor/etc. invent slogans (and the text-safe margin would invite text).
    const allowText = decorAllowsGeneratedText({
      promptBlob: raw,
      userPrompt,
    });
    const textRule = allowText
      ? buildDecorTextSafeMarginShortConstraint()
      : buildDecorNoTextUnlessAskedShortConstraint();
    const shortConstraints = cylindricalWrap
      ? orient +
        "Full-bleed background to all edges. Keep text and focal subjects in the center 60% (cylindrical wrap safe area). "
      : orient +
        "Full-bleed, edge-to-edge, no borders, no blank margins, no letterboxing — paint to all four edges. " +
        textRule;
    compressed = shortConstraints + compressed;
  }

  // Apparel text styles (Opinionated / Quotes) still need a safe margin when text is expected.
  if (
    isApparel &&
    !isAllOverPrint &&
    styleAllowsGeneratedText(null, raw)
  ) {
    compressed = buildDecorTextSafeMarginShortConstraint() + compressed;
  }

  // Hard truncate — preserve the user's artwork description over verbose constraints
  if (compressed.length > PROMPT_MAX_LENGTH) {
    const artMax = artworkSection ? Math.min(artworkSection.length, 380) : 0;
    const headMax = PROMPT_MAX_LENGTH - artMax - (artMax > 0 ? 4 : 0);
    const head = compressed.substring(0, Math.max(0, headMax));
    compressed = artMax > 0 ? `${head} ... ${artworkSection.substring(0, artMax)}` : head;
  }

  return compressed;
}

export function buildGptImage2ReplicateInput(params: {
  prompt: string;
  aspectRatio?: string;
  inputImageUrl?: string | string[] | null;
  quality?: string | null;
}): Record<string, unknown> {
  const quality = resolveGenerationQuality(params.quality);
  const input: Record<string, unknown> = {
    prompt: params.prompt,
    background: "transparent",
    output_format: "png",
    quality,
    aspect_ratio: mapGptImage2AspectRatio(params.aspectRatio),
    number_of_images: 1,
  };
  if (params.inputImageUrl) {
    const urls = Array.isArray(params.inputImageUrl) ? params.inputImageUrl : [params.inputImageUrl];
    const filtered = urls.filter(Boolean);
    if (filtered.length) input.input_images = filtered;
  }
  return input;
}

/**
 * Minimal public wrapper around the Replicate gpt-image-2.5 prediction loop for
 * callers that already know their model slug and exact per-call parameters
 * (size, quality, background, output_format, output_compression, moderation).
 *
 * Unlike `generateImageBase64`, this skips the GenerationPlan / style-route
 * machinery — My Pet (server/my-pet.ts) composes its own prompt and holds its
 * own settings, so it just needs a direct "image edit with two references →
 * PNG bytes" primitive routed through REPLICATE_API_TOKEN.
 */
export type ReplicateImageEditResult = {
  mimeType: string;
  data: string;
  durationMs: number;
  providerRequestId: string | null;
  /** urls.get from the Replicate create response — clickable from Railway logs / admin audit page. */
  providerRequestUrl: string | null;
  /** Null if the alpha check could not run; false = came back opaque despite transparent request. */
  transparent: boolean | null;
  transparentFraction: number | null;
};

export async function renderReplicateModelEdit(opts: {
  token: string;
  modelSlug: string;
  input: Record<string, unknown>;
  checkTransparency?: boolean;
}): Promise<ReplicateImageEditResult> {
  const started = Date.now();
  console.log(`[Replicate] edit model=${opts.modelSlug} keys=${Object.keys(opts.input).join(",")}`);
  const created = await createGptImage2Prediction(opts.token, opts.input, opts.modelSlug);
  const result = await pollAndDownload(opts.token, created);
  const durationMs = Date.now() - started;
  const providerRequestUrl =
    created.urls?.get ||
    (created.id ? `https://replicate.com/p/${created.id}` : null);
  if (providerRequestUrl) {
    console.log(
      `[Replicate] ${opts.modelSlug} prediction ok id=${created.id ?? "unknown"} ` +
        `durationMs=${durationMs} url=${providerRequestUrl}`,
    );
  }
  let transparent: boolean | null = null;
  let transparentFraction: number | null = null;
  if (opts.checkTransparency) {
    try {
      const report = await measureTransparency(result.data);
      transparentFraction = report.transparentFraction;
      transparent = !isOpaqueNativeOutput(report);
      console.log(
        `[Replicate] ${opts.modelSlug} alpha check: transparent=${report.transparentFraction.toFixed(3)} ` +
          `opaqueBorder=${report.opaqueBorderFraction.toFixed(3)} ok=${transparent}`,
      );
    } catch (err) {
      console.warn(`[Replicate] ${opts.modelSlug} transparency check failed:`, (err as Error)?.message ?? err);
    }
  }
  return {
    mimeType: result.mimeType,
    data: result.data,
    durationMs,
    providerRequestId: created.id ?? null,
    providerRequestUrl,
    transparent,
    transparentFraction,
  };
}

export async function renderReplicateImageEdit(opts: {
  token: string;
  modelSlug: string;
  prompt: string;
  /** HTTPS URLs or `data:image/png;base64,...` URLs — both accepted by Replicate. */
  references: string[];
  size: string;
  quality: "low" | "medium" | "high";
  background: "transparent" | "opaque";
  outputFormat: "png" | "jpeg" | "webp";
  outputCompression: number;
  moderation: "low" | "auto";
}): Promise<ReplicateImageEditResult> {
  const refs = (opts.references ?? []).filter((u): u is string => typeof u === "string" && u.length > 0);
  const input: Record<string, unknown> = {
    prompt: opts.prompt,
    input_images: refs,
    size: opts.size,
    quality: opts.quality,
    background: opts.background,
    output_format: opts.outputFormat,
    output_compression: opts.outputCompression,
    moderation: opts.moderation,
    number_of_images: 1,
  };
  const started = Date.now();
  console.log(
    `[Replicate] edit model=${opts.modelSlug} size=${opts.size} quality=${opts.quality} ` +
      `background=${opts.background} refs=${refs.length} moderation=${opts.moderation}`,
  );
  const created = await createGptImage2Prediction(opts.token, input, opts.modelSlug);
  const result = await pollAndDownload(opts.token, created);
  const durationMs = Date.now() - started;
  // Audit link for support tickets: click from Railway logs → exact Replicate prediction.
  // Replicate's public prediction URL is p.replicate.com/<id> regardless of which account
  // the token points at (the dashboard page resolves owner server-side).
  const providerRequestUrl =
    created.urls?.get ||
    (created.id ? `https://replicate.com/p/${created.id}` : null);
  if (providerRequestUrl) {
    console.log(
      `[Replicate] ${opts.modelSlug} prediction ok id=${created.id ?? "unknown"} ` +
        `durationMs=${durationMs} url=${providerRequestUrl}`,
    );
  }
  let transparent: boolean | null = null;
  let transparentFraction: number | null = null;
  if (opts.background === "transparent") {
    try {
      const report = await measureTransparency(result.data);
      transparentFraction = report.transparentFraction;
      transparent = !isOpaqueNativeOutput(report);
      console.log(
        `[Replicate] ${opts.modelSlug} alpha check: transparent=${report.transparentFraction.toFixed(3)} ` +
          `opaqueBorder=${report.opaqueBorderFraction.toFixed(3)} ok=${transparent}`,
      );
    } catch (err) {
      console.warn(`[Replicate] ${opts.modelSlug} transparency check failed:`, (err as Error)?.message ?? err);
    }
  }
  return {
    mimeType: result.mimeType,
    data: result.data,
    durationMs,
    providerRequestId: created.id ?? null,
    providerRequestUrl,
    transparent,
    transparentFraction,
  };
}

async function createGptImage2Prediction(
  token: string,
  input: Record<string, unknown>,
  modelSlug = "openai/gpt-image-2",
): Promise<ReplicatePrediction> {
  const url = `https://api.replicate.com/v1/models/${modelSlug}/predictions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ input }),
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    console.error("[Replicate] gpt-image-2 FAIL LOUD — full error body:", text);
    console.error("[Replicate] gpt-image-2 request quality=", input.quality, "background=", input.background);
    if (res.status === 400 || res.status === 422) {
      throw new GptImage2TransparentRejectedError(res.status, text);
    }
    throw new Error(`Replicate gpt-image-2 HTTP ${res.status}: ${text}`);
  }
  return json;
}

/**
 * Run a single Replicate prediction and return the result.
 */
async function runPrediction(
  token: string,
  version: string,
  input: Record<string, any>,
): Promise<{ mimeType: string; data: string }> {
  console.log("[Replicate] Creating prediction with version:", version);
  const imgInput = input.image_input;
  const imgType = imgInput?.[0]?.startsWith?.("data:") ? "data-url" : imgInput?.[0] ? "http-url" : "none";
  const imgSize = imgInput?.[0]?.length || 0;
  console.log("[Replicate] Input aspect_ratio:", input.aspect_ratio, "output_format:", input.output_format, "image_input:", imgType, `(${imgSize} chars)`);
  console.log("[Replicate] Prompt length:", input.prompt?.length, "first 200 chars:", input.prompt?.substring(0, 200));

  const created: ReplicatePrediction = await fetchJson(
    "https://api.replicate.com/v1/predictions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ version, input }),
    }
  );

  console.log("[Replicate] Prediction created:", created.id, "status:", created.status);
  return pollAndDownload(token, created);
}

async function pollAndDownload(
  token: string,
  created: ReplicatePrediction,
): Promise<{ mimeType: string; data: string }> {
  let prediction = created;

  for (let i = 0; i < 120; i++) {
    if (prediction.status === "succeeded") break;
    if (prediction.status === "failed" || prediction.status === "canceled") {
      console.error("[Replicate] Generation failed:", {
        predictionId: prediction.id,
        status: prediction.status,
        error: prediction.error,
        fullPrediction: JSON.stringify(prediction).substring(0, 2000),
      });
      throw new Error(
        `Replicate generation ${prediction.status} (id=${prediction.id}): ${JSON.stringify(prediction.error) || "Unknown error"}`
      );
    }

    await sleep(1000);

    prediction = await fetchJson(
      `https://api.replicate.com/v1/predictions/${prediction.id}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      }
    );
  }

  if (prediction.status !== "succeeded") {
    throw new Error(`Replicate generation timed out (status=${prediction.status})`);
  }

  console.log("[Replicate] Prediction succeeded, output:", JSON.stringify(prediction.output));

  const imageUrl = pickFirstImageUrl(prediction.output);
  if (!imageUrl) {
    console.error("[Replicate] Could not extract image URL from output:", prediction.output);
    throw new Error("Replicate succeeded but did not return an image URL in output");
  }

  console.log("[Replicate] Extracted image URL:", imageUrl.substring(0, 100) + "...");

  return await urlToBase64(imageUrl);
}

/**
 * The prompt string the renderer actually receives: layered compression, then
 * the opaque-decor output rules when that path applies them. Shared so a
 * staging probe can record the same text it asks the model to paint.
 */
export function resolveModelPrompt(params: GenerateImageParams): {
  direct: Extract<NonNullable<GenerationPlan["imagePath"]>, { kind: "direct-openai" }> | null;
  directGoogle: Extract<NonNullable<GenerationPlan["imagePath"]>, { kind: "direct-google" }> | null;
  replicateRoute: Extract<NonNullable<GenerationPlan["imagePath"]>, { kind: "replicate" }> | null;
  nativeTransparent: boolean;
  compressedPrompt: string;
  sentPrompt: string;
} {
  const planPath = params.generationPlan?.imagePath;
  const direct = planPath && planPath !== "legacy" && planPath.kind === "direct-openai" ? planPath : null;
  const directGoogle = planPath && planPath !== "legacy" && planPath.kind === "direct-google" ? planPath : null;
  const replicateRoute = planPath && planPath !== "legacy" && planPath.kind === "replicate" ? planPath : null;
  const nativeTransparent = direct
    ? direct.background === "transparent"
    : replicateRoute
      ? replicateRoute.background === "transparent"
      : directGoogle == null && (params.nativeTransparent === true || isGptImage2Model(params.generationModel));
  const compressedPrompt = compressPrompt(
    params.prompt,
    params.isApparel ?? false,
    params.isAllOverPrint ?? false,
    params.userPrompt,
    params.isPatternStyle,
    params.aspectRatio,
    params.cylindricalWrap,
    nativeTransparent,
    params.layered === true,
    params.layered === true && params.packLayered === true,
  );
  const opaqueRules = (fullBleedWallArt: boolean) =>
    withDirectGeminiDecorRules(compressedPrompt, { fullBleedWallArt });
  const sentPrompt = direct
    ? direct.background === "transparent"
      ? compressedPrompt
      : opaqueRules(direct.fullBleedWallArt)
    : directGoogle
      ? opaqueRules(directGoogle.fullBleedWallArt)
      : replicateRoute
        ? replicateRoute.background === "transparent"
          ? compressedPrompt
          : opaqueRules(replicateRoute.fullBleedWallArt)
        : compressedPrompt;
  return { direct, directGoogle, replicateRoute, nativeTransparent, compressedPrompt, sentPrompt };
}

/**
 * Main helper: generate an image via Replicate and return base64 + mimeType.
 * Retries up to 2 times on failure, cycling through fallback aspect ratios.
 */
export async function generateImageBase64(
  params: GenerateImageParams
): Promise<GenerateImageResult> {
  const { direct, directGoogle, replicateRoute, nativeTransparent, compressedPrompt, sentPrompt } = resolveModelPrompt(params);

  if (params.layered === true) {
    const hex = countChromaHexMentions(compressedPrompt);
    const modelLabel = direct
      ? selectRenderer(direct).model
      : directGoogle
        ? selectRenderer(directGoogle).model
        : replicateRoute
          ? replicateRoute.model
          : nativeTransparent
          ? "gpt-image-2"
          : "nano-banana";
    console.log(
      `[layered] model=${modelLabel} chromaHexMentions=${hex} plate=${hex > 0 ? "yes" : "none"} (${compressedPrompt.length} chars):\n${compressedPrompt}`,
    );
  }

  if (direct) {
    // Credential first: a missing dedicated key fails before any work, never falls back.
    const apiKey = await readCredential(direct.credential);
    const renderer = selectRenderer(direct);
    const references = (Array.isArray(params.inputImageUrl) ? params.inputImageUrl : [params.inputImageUrl]).filter(
      (u): u is string => typeof u === "string" && u.length > 0,
    );
    const transparent = direct.background === "transparent";
    const enforce = transparent && params.transparencyCheck === "enforce";
    if (!transparent) {
      console.log(`[OpenAI] opaque decor output rules applied (fullBleedWallArt=${direct.fullBleedWallArt})`);
    }
    const started = Date.now();
    let usageTotal: OpenAIImageUsage | null = null;
    for (let attempt = 1; ; attempt++) {
      const result = await renderOpenAIImage({
        apiKey,
        credential: direct.credential,
        renderer,
        prompt: sentPrompt,
        aspectRatio: params.aspectRatio,
        background: direct.background,
        references,
        user: params.endUserId,
      });
      if (result.usage) {
        usageTotal = usageTotal
          ? {
              inputTokens: usageTotal.inputTokens + result.usage.inputTokens,
              outputTokens: usageTotal.outputTokens + result.usage.outputTokens,
              totalTokens: usageTotal.totalTokens + result.usage.totalTokens,
              textInputTokens: usageTotal.textInputTokens + result.usage.textInputTokens,
              imageInputTokens: usageTotal.imageInputTokens + result.usage.imageInputTokens,
            }
          : result.usage;
      }
      if (!transparent) {
        return {
          mimeType: result.mimeType,
          data: result.data,
          meta: {
            provider: "openai",
            credentialRefId: direct.credential.id,
            credentialScope: direct.credential.scope,
            model: renderer.model,
            quality: renderer.quality,
            size: result.size,
            attempts: attempt,
            durationMs: Date.now() - started,
            transparent: null,
            transparentFraction: null,
            usage: usageTotal,
            estimatedCostUsd: estimateOpenAIImageCostUsd(usageTotal, renderer),
            providerRequestId: result.requestId,
            providerMime: result.mimeType,
          },
        };
      }
      try {
        const cleaned = await cleanupNativeAlphaPng(result.data);
        result.data = cleaned.data;
        const c = cleaned.report;
        console.log(
          `[OpenAI] alpha cleanup haze=${c.hazeCleared} solid=${c.solidPromoted} ` +
            `strayBlobs=${c.strayBlobsRemoved} strayPx=${c.strayPixelsRemoved}`,
        );
      } catch (err) {
        console.warn("[OpenAI] alpha cleanup skipped:", (err as Error)?.message ?? err);
      }
      let opaque = false;
      let transparentFraction: number | null = null;
      try {
        const report = await measureTransparency(result.data);
        opaque = isOpaqueNativeOutput(report);
        transparentFraction = report.transparentFraction;
        const summary =
          `hasAlpha=${report.hasAlpha} transparent=${report.transparentFraction.toFixed(3)} ` +
          `opaqueBorder=${report.opaqueBorderFraction.toFixed(3)}`;
        if (opaque) console.warn(`[OpenAI] ${renderer.model} returned OPAQUE output (${summary}) attempt=${attempt}`);
        else console.log(`[OpenAI] ${renderer.model} transparency ok (${summary})`);
      } catch (err) {
        console.warn(`[OpenAI] ${renderer.model} transparency check failed:`, (err as Error)?.message ?? err);
      }
      if (!opaque || !enforce || (attempt >= 2 && params.returnOpaque === true)) {
        return {
          mimeType: result.mimeType,
          data: result.data,
          meta: {
            provider: "openai",
            credentialRefId: direct.credential.id,
            credentialScope: direct.credential.scope,
            model: renderer.model,
            quality: renderer.quality,
            size: result.size,
            attempts: attempt,
            durationMs: Date.now() - started,
            transparent: !opaque,
            transparentFraction,
            usage: usageTotal,
            estimatedCostUsd: estimateOpenAIImageCostUsd(usageTotal, renderer),
            providerRequestId: result.requestId,
            providerMime: "image/png",
          },
        };
      }
      if (attempt >= 2) throw new GptImage2OpaqueOutputError();
      console.log(`[OpenAI] ${renderer.model} retrying once for native transparency`);
    }
  }

  if (directGoogle) {
    // Credential first: a missing dedicated key fails before any work, never falls back.
    const apiKey = await readCredential(directGoogle.credential);
    const renderer = selectRenderer(directGoogle);
    const references = (Array.isArray(params.inputImageUrl) ? params.inputImageUrl : [params.inputImageUrl]).filter(
      (u): u is string => typeof u === "string" && u.length > 0,
    );
    const started = Date.now();
    // Renderer-layer output rules go before every style/concept layer; creative text is unchanged.
    console.log(`[Google] decor output rules applied (fullBleedWallArt=${directGoogle.fullBleedWallArt}, +${sentPrompt.length - compressedPrompt.length} chars)`);
    // Same aspect fallback order as the legacy Nano Banana path; resolution comes from the plan.
    const ratios = [mapToSupportedAspectRatio(params.aspectRatio), "1:1", "3:4"];
    let lastError: unknown = null;
    for (let attempt = 0; attempt < ratios.length; attempt++) {
      try {
        const result = await renderGoogleImage({
          apiKey,
          credential: directGoogle.credential,
          renderer,
          prompt: sentPrompt,
          aspectRatio: ratios[attempt],
          imageSize: directGoogle.imageSize,
          references,
        });
        let size: string | null = null;
        try {
          const meta = await sharp(Buffer.from(result.data, "base64")).metadata();
          size = meta.width && meta.height ? `${meta.width}x${meta.height}` : null;
        } catch {
          /* size is telemetry only */
        }
        return {
          mimeType: result.mimeType,
          data: result.data,
          meta: {
            provider: "google",
            credentialRefId: directGoogle.credential.id,
            credentialScope: directGoogle.credential.scope,
            model: renderer.model,
            quality: renderer.supportsImageSize === false ? "native" : directGoogle.imageSize,
            size,
            attempts: attempt + 1,
            durationMs: Date.now() - started,
            transparent: null,
            transparentFraction: null,
            usage: result.usage,
            estimatedCostUsd: estimateGoogleImageCostUsd(result.usage, renderer),
            providerRequestId: result.requestId,
            providerMime: result.mimeType,
          },
        };
      } catch (err) {
        lastError = err;
        const category = err instanceof ProviderRequestError ? err.category : null;
        console.error(`[Google] Attempt ${attempt + 1}/${ratios.length} failed:`, (err as Error)?.message ?? err);
        // Only aspect/format-type failures are worth another ratio.
        if (category && ["auth", "moderation", "rate_limit", "reference_unavailable"].includes(category)) break;
      }
    }
    throw lastError ?? new Error("All Google generation attempts failed");
  }

  const token = await resolveReplicateToken(params.generationPlan);

  if (replicateRoute) {
    const started = Date.now();
    const transparent = replicateRoute.background === "transparent";
    const prompt = sentPrompt;
    const urls = (Array.isArray(params.inputImageUrl) ? params.inputImageUrl : [params.inputImageUrl]).filter(
      (u): u is string => typeof u === "string" && u.length > 0,
    );
    let input: Record<string, unknown>;
    if (replicateRoute.routeId === "replicate-flare") {
      input = buildGptImage2ReplicateInput({
        prompt,
        aspectRatio: params.aspectRatio,
        inputImageUrl: urls,
        quality: params.generationQuality,
      });
      input.background = transparent ? "transparent" : "opaque";
    } else {
      input = { prompt, aspect_ratio: mapToSupportedAspectRatio(params.aspectRatio), output_format: "png" };
      if (urls.length) input.image_input = urls;
    }
    console.log(`[Replicate] route=${replicateRoute.routeId} model=${replicateRoute.model} background=${replicateRoute.background}`);
    const created = await createGptImage2Prediction(token, input, replicateRoute.model);
    const result = await pollAndDownload(token, created);
    let transparentFraction: number | null = null;
    let hasTransparency: boolean | null = null;
    if (transparent) {
      try {
        const report = await measureTransparency(result.data);
        transparentFraction = report.transparentFraction;
        hasTransparency = !isOpaqueNativeOutput(report);
        console.log(
          `[Replicate] ${replicateRoute.model} alpha check: transparent=${report.transparentFraction.toFixed(3)} ` +
            `opaqueBorder=${report.opaqueBorderFraction.toFixed(3)} ok=${hasTransparency}`,
        );
      } catch (err) {
        console.warn(`[Replicate] ${replicateRoute.model} transparency check failed:`, (err as Error)?.message ?? err);
      }
      if (hasTransparency === false && params.transparencyCheck === "enforce") throw new GptImage2OpaqueOutputError();
    }
    return {
      ...result,
      meta: {
        provider: "replicate",
        credentialRefId: replicateRoute.credential.id,
        credentialScope: replicateRoute.credential.scope,
        model: replicateRoute.model,
        quality: replicateRoute.routeId === "replicate-flare" ? String(input.quality ?? "") || null : null,
        size: null,
        attempts: 1,
        durationMs: Date.now() - started,
        transparent: hasTransparency,
        transparentFraction,
        usage: null,
        estimatedCostUsd: null,
        providerRequestId: created.id ?? null,
        providerMime: result.mimeType,
      },
    };
  }

  if (nativeTransparent || isGptImage2Model(params.generationModel)) {
    const quality: GenerationQuality = resolveGenerationQuality(params.generationQuality);
    const input = buildGptImage2ReplicateInput({
      prompt: compressedPrompt,
      aspectRatio: params.aspectRatio,
      inputImageUrl: params.inputImageUrl,
      quality,
    });
    if (params.layered !== true) {
      logComposedPrompt(compressedPrompt, "gpt-image-2");
    }
    console.log(
      `[Replicate] gpt-image-2 quality=${quality} estimatedCostUsd=${estimatedGptImage2CostUsd(quality)} background=transparent`,
    );
    const enforce = params.transparencyCheck === "enforce";
    for (let attempt = 1; ; attempt++) {
      const created = await createGptImage2Prediction(token, input);
      console.log("[Replicate] gpt-image-2 prediction created:", created.id, "status:", created.status);
      const result = await pollAndDownload(token, created);
      let opaque = false;
      try {
        const report = await measureTransparency(result.data);
        opaque = isOpaqueNativeOutput(report);
        const summary =
          `hasAlpha=${report.hasAlpha} transparent=${report.transparentFraction.toFixed(3)} ` +
          `opaqueBorder=${report.opaqueBorderFraction.toFixed(3)}`;
        if (opaque) console.warn(`[Replicate] gpt-image-2 returned OPAQUE output (${summary}) attempt=${attempt}`);
        else console.log(`[Replicate] gpt-image-2 transparency ok (${summary})`);
      } catch (err) {
        // The check never blocks a result it could not read.
        console.warn("[Replicate] gpt-image-2 transparency check failed:", err);
      }
      if (!opaque || !enforce) return result;
      if (attempt >= 2) throw new GptImage2OpaqueOutputError();
      console.log("[Replicate] gpt-image-2 retrying once for native transparency");
    }
  }

  const version = getReplicateModelVersion();
  const requestedAspectRatio = mapToSupportedAspectRatio(params.aspectRatio);

  // Attempt 0: requested aspect ratio, Attempt 1: 1:1, Attempt 2: 3:4
  const fallbackRatios = [requestedAspectRatio, "1:1", "3:4"];

  let lastError: Error | null = null;

  for (let attempt = 0; attempt < fallbackRatios.length; attempt++) {
    const aspectRatio = fallbackRatios[attempt];

    if (attempt > 0) {
      console.log(`[Replicate] Retry #${attempt} — switching aspect_ratio to "${aspectRatio}"`);
    }

    const input: Record<string, any> = {
      prompt: compressedPrompt,
      aspect_ratio: aspectRatio,
      output_format: "png",
    };

    if (params.inputImageUrl) {
      const urls = Array.isArray(params.inputImageUrl) ? params.inputImageUrl : [params.inputImageUrl];
      input.image_input = urls.filter(Boolean);
    }

    try {
      return await runPrediction(token, version, input);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      console.error(`[Replicate] Attempt ${attempt + 1}/${fallbackRatios.length} failed:`, lastError.message);
    }
  }

  throw lastError || new Error("All Replicate generation attempts failed");
}
