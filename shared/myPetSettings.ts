/**
 * My Pet — storefront pet-swap on a published Petposterous catalogue design.
 *
 * One base prompt for every design, editable on the admin settings page with
 * no redeploy. Per-style tweak lines are blank by default and only appended
 * when that design's own artStyle matches. The print-rule suffix is fixed —
 * shown read-only on the settings page — and always appended last.
 *
 * Style ids must match `PRINT_PATHS` in server/flywheel-print-file.ts. Kept
 * as a separate literal list here (not imported) so this module stays usable
 * from the client bundle without pulling in server-only (sharp/Replicate) code.
 */

import type { MyPetRenderRoute, MyPetStyleRenderRoutes } from "./myPetRenderRoute";
import { MY_PET_PLATFORM_RENDER_ROUTE } from "./myPetRenderRoute";

export const MY_PET_ART_STYLES = [
  "woodcut",
  "folk-graphic",
  "bold-type",
  "pen-ink",
  "vintage-engraving",
  "retro-character",
] as const;
export type MyPetArtStyle = (typeof MY_PET_ART_STYLES)[number];

export function isMyPetArtStyle(value: unknown): value is MyPetArtStyle {
  return MY_PET_ART_STYLES.includes(String(value) as MyPetArtStyle);
}

export const MY_PET_DEFAULT_BASE_PROMPT =
  "Replace the animal in this design with the pet in the photo, matching its markings and features. " +
  "Keep the art style, composition, pose, props and lettering exactly as they are.";

/**
 * Always sent, after the editable base prompt. A saved base prompt cannot drop it.
 * Identity comes from the photo. Expression stays with the original artwork.
 */
export const MY_PET_LOCKED_EXPRESSION_RULE =
  "Keep the original artwork's facial expression, eye direction, brow angle and emotional attitude exactly. " +
  "Take only the pet's identity from the photo: breed shape, colours, markings, ears and fur. " +
  "Never copy the photo's expression or mood.";

/**
 * Always sent, after the editable base prompt. A saved base prompt cannot drop it.
 * Same block for every design and both shirt types.
 */
export const MY_PET_LOCKED_IDENTITY_RULE =
  "ONLY CHANGE THE PET'S IDENTITY: Replace only the animal's breed shape, coat colour, fur and markings with the pet in Image 2. Everything else in Image 1 stays untouched and pixel-faithful: the facial expression, eye direction and attitude; the pose and facing; anything the animal is wearing or holding (clothing, hats, collars, accessories); all props and scenery; all lettering (same words, font, stroke weight, size, spacing and position, never thickened or redrawn); colours, composition and framing. " +
  "ANATOMY: Draw only the legs, paws, ears, eyes and tail that species really has, each joined naturally to the body. No extra, missing, fused, twisted or floating limbs.";

/** Always appended last. Read-only on the settings page — not stored per shop. */
export const MY_PET_LOCKED_PRINT_RULES =
  "Transparent background. No outline or stroke around text. No added text or watermarks. " +
  "Artwork centred with nothing cropped.";

/** Appended only for the Ideogram route. The Sunburst prompt stays unchanged. */
export const MY_PET_IDEOGRAM_PROMPT_ADDITION =
  "Keep image 1's transparent background. Gaps and negative space stay fully transparent so the shirt shows through. " +
  "Never draw a checkerboard or a solid backdrop. Keep the lettering, layout, line technique and ink colours exactly. Change only the pet.";

export function appendMyPetRoutePrompt(
  prompt: string,
  route: { provider: string; model: string },
): string {
  if (route.provider !== "replicate" || route.model !== "ideogram") return prompt;
  if (prompt.includes(MY_PET_IDEOGRAM_PROMPT_ADDITION)) return prompt;
  return `${prompt} ${MY_PET_IDEOGRAM_PROMPT_ADDITION}`;
}

/**
 * Inserted once when a source design has Ink only on. Replaces the four
 * coat-colour preservation lines identified in the prompt diagnostic:
 * the saved base-prompt coat rule, the locked expression colour take,
 * the locked identity coat-colour swap, and the pose colouring line.
 */
export const MY_PET_INK_ONLY_INSTRUCTION =
  "Render the pet's coat and markings using ONLY the original artwork's ink colour(s), as light and dark tones of those colour(s). Use the same line, hatching and engraved style as the original. Do NOT use the pet's real coat colour.";

const BASE_PROMPT_REAL_COAT_RULE =
  /(?:matching its breed shape, markings, features and real coat colours\.\s*)?Keep those colours even if the design is black and white or single-ink, shown as a natural tint inside the same art style and shading\.\s*Do not wash the fur to greyscale or to the design's ink colour\./i;

/** Drop the saved base-prompt coat-colour rule. Leaves every other base sentence. */
export function stripMyPetBasePromptCoatColourRule(basePrompt: string): string {
  const stripped = String(basePrompt || "")
    .replace(BASE_PROMPT_REAL_COAT_RULE, "matching its breed shape, markings and features.")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return stripped || MY_PET_DEFAULT_BASE_PROMPT;
}

function inkOnlyExpressionRule(): string {
  return MY_PET_LOCKED_EXPRESSION_RULE.replace(
    "breed shape, colours, markings, ears and fur",
    "breed shape, markings, ears and fur",
  );
}

function inkOnlyIdentityRule(): string {
  return MY_PET_LOCKED_IDENTITY_RULE.replace(
    "breed shape, coat colour, fur and markings",
    "breed shape, fur and markings",
  );
}

export type MyPetCaps = {
  /** Generations per shopper on one product listing (first go plus retries). */
  perListing: number;
  /** Generations per shopper per day, across the whole store. */
  perDay: number;
  /** Extra attempts on that product once the shopper gives an email. */
  emailBonus: number;
};

export const MY_PET_DEFAULT_CAPS: MyPetCaps = {
  perListing: 2,
  perDay: 20,
  emailBonus: 2,
};

export type MyPetStyleTweaks = Partial<Record<MyPetArtStyle, string>>;

/**
 * Per-call Replicate parameters for the pet-swap image edit, surfaced on the
 * admin settings page so we can tune cost/quality without a redeploy.
 *
 * Defaults are the measured ones for Sunburst via Replicate: medium quality,
 * 1024×1536 PNG transparent at compression 90, moderation low — roughly $0.05
 * and 20–25s per call. Changing size/quality moves both numbers. See
 * server/my-pet.ts for the model-slug binding and provider plumbing.
 */
export type MyPetRenderParams = {
  quality: "low" | "medium" | "high";
  background: "transparent" | "opaque";
  /** Supported size strings: "1024x1024" | "1024x1536" | "1536x1024" | "auto". */
  size: string;
  outputFormat: "png" | "jpeg" | "webp";
  /** 0–100. Only meaningful for png/webp. */
  outputCompression: number;
  moderation: "low" | "auto";
};

export const MY_PET_DEFAULT_RENDER_PARAMS: MyPetRenderParams = {
  quality: "medium",
  background: "transparent",
  size: "1024x1536",
  outputFormat: "png",
  outputCompression: 90,
  moderation: "low",
};

/**
 * Flat per-call cost used to populate `my_pet_renders.estimated_cost_usd` and
 * `generation_events.estimated_cost_usd` for Sunburst via Replicate. Replicate's
 * API does not return per-prediction token usage, so we record the measured
 * number. Update if you change `MY_PET_DEFAULT_RENDER_PARAMS` and re-measure.
 */
export const MY_PET_SUNBURST_ESTIMATED_COST_USD = 0.05;

export type MyPetSettings = {
  shopDomain: string;
  basePrompt: string;
  styleTweaks: MyPetStyleTweaks;
  caps: MyPetCaps;
  renderParams: MyPetRenderParams;
  renderRoute: MyPetRenderRoute;
  styleRenderRoutes: MyPetStyleRenderRoutes;
  /** Shop-currency minor units added to a newly minted My Pet shadow. */
  surchargeCents: number;
  /** Press / save-email From name. Null uses the shop default, then RESEND_FROM. */
  emailFromName: string | null;
  /** Press / save-email From address. Null uses the shop default, then RESEND_FROM. */
  emailFromAddress: string | null;
  /** Press / save-email Reply-To. Sent only with a saved or shop-default address. */
  emailReplyTo: string | null;
};

export function defaultMyPetSettings(shopDomain: string): MyPetSettings {
  return {
    shopDomain,
    basePrompt: MY_PET_DEFAULT_BASE_PROMPT,
    styleTweaks: {},
    caps: { ...MY_PET_DEFAULT_CAPS },
    renderParams: { ...MY_PET_DEFAULT_RENDER_PARAMS },
    renderRoute: { ...MY_PET_PLATFORM_RENDER_ROUTE },
    styleRenderRoutes: {},
    surchargeCents: 0,
    emailFromName: null,
    emailFromAddress: null,
    emailReplyTo: null,
  };
}

function clampCapNumber(value: unknown, fallback: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(500, Math.max(0, n));
}

/** Clamp/sanitize a caps payload from the settings page. Unknown/invalid fields fall back to current values. */
export function sanitizeMyPetCaps(raw: unknown, fallback: MyPetCaps): MyPetCaps {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    perListing: clampCapNumber(r.perListing, fallback.perListing),
    perDay: clampCapNumber(r.perDay, fallback.perDay),
    emailBonus: clampCapNumber(r.emailBonus, fallback.emailBonus),
  };
}

export function sanitizeMyPetStyleTweaks(raw: unknown): MyPetStyleTweaks {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: MyPetStyleTweaks = {};
  for (const style of MY_PET_ART_STYLES) {
    const v = r[style];
    if (typeof v === "string" && v.trim()) out[style] = v.trim().slice(0, 600);
  }
  return out;
}

const RENDER_QUALITIES: MyPetRenderParams["quality"][] = ["low", "medium", "high"];
const RENDER_BACKGROUNDS: MyPetRenderParams["background"][] = ["transparent", "opaque"];
const RENDER_FORMATS: MyPetRenderParams["outputFormat"][] = ["png", "jpeg", "webp"];
const RENDER_MODERATIONS: MyPetRenderParams["moderation"][] = ["low", "auto"];
const RENDER_SIZES_ALLOWED = new Set(["1024x1024", "1024x1536", "1536x1024", "auto"]);

/** Clamp/sanitize a renderParams payload. Unknown/invalid fields fall back to current values. */
export function sanitizeMyPetRenderParams(raw: unknown, fallback: MyPetRenderParams): MyPetRenderParams {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pickEnum = <T extends string>(value: unknown, allowed: readonly T[], current: T): T =>
    typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : current;
  const sizeRaw = typeof r.size === "string" ? r.size.trim() : "";
  const size = RENDER_SIZES_ALLOWED.has(sizeRaw) ? sizeRaw : fallback.size;
  const compressionNum = Math.round(Number(r.outputCompression));
  const outputCompression = Number.isFinite(compressionNum)
    ? Math.min(100, Math.max(0, compressionNum))
    : fallback.outputCompression;
  return {
    quality: pickEnum(r.quality, RENDER_QUALITIES, fallback.quality),
    background: pickEnum(r.background, RENDER_BACKGROUNDS, fallback.background),
    size,
    outputFormat: pickEnum(r.outputFormat, RENDER_FORMATS, fallback.outputFormat),
    outputCompression,
    moderation: pickEnum(r.moderation, RENDER_MODERATIONS, fallback.moderation),
  };
}

export type CandidateDetailsForPrompt = {
  species: string;
  artStyle: string;
  /** The design's exact wording/lettering, if any. Empty = no punchline. */
  punchline: string;
};

/**
 * Assemble the My Pet edit prompt for one design: base, then that design's
 * style tweak (if any and if it is non-blank), then the design's own stored
 * details, then the locked expression rule, the locked identity block, and
 * the locked print rules last. Image 1 is the finished design, Image 2 is
 * the shopper's pet photo. The locked blocks are not part of the saved base.
 */
export const MY_PET_DESIGN_NOTES_MAX = 500;

/** Trim and cap per-design My Pet notes. Blank becomes null so the prompt stays unchanged. */
export function sanitizeMyPetDesignNotes(raw: unknown): string | null {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, MY_PET_DESIGN_NOTES_MAX);
  return text || null;
}

export type MyPetPromptNotes = {
  /** Cheap vision read of the shopper's photo. Empty when that pass did not run. */
  petDescription?: string;
  /** Stored pose of the original design. Empty when the design has no note yet. */
  poseNote?: string;
  /** Frames, borders, badges, and other graphics this design must keep. */
  keepElements?: string;
  /** Extra instructions for this design only. Blank leaves the prompt unchanged. */
  designNotes?: string;
  /** Source listing handle, used only in the admin prompt breakdown. */
  sourceDesignHandle?: string;
  /** When true, swap the four coat-colour lines for the ink-only instruction. Default off. */
  inkOnly?: boolean;
};

export type MyPetPromptPart = {
  order: number;
  key: string;
  label: string;
  source: string;
  text: string;
};

export type MyPetAssembledPrompt = {
  prompt: string;
  parts: MyPetPromptPart[];
};

function promptPart(
  order: number,
  key: string,
  label: string,
  source: string,
  text: string,
): MyPetPromptPart {
  return { order, key, label, source, text };
}

/** Same concatenation as buildMyPetPrompt, plus a labelled part list for admin. */
export function assembleMyPetPrompt(
  settings: Pick<MyPetSettings, "basePrompt" | "styleTweaks">,
  candidate: CandidateDetailsForPrompt,
  notes?: MyPetPromptNotes,
): MyPetAssembledPrompt {
  const parts: MyPetPromptPart[] = [];
  const push = (key: string, label: string, source: string, text: string) => {
    parts.push(promptPart(parts.length + 1, key, label, source, text));
  };
  push(
    "image-labels",
    "Image labels",
    "App wrapper",
    "Image 1 is the finished design. Image 2 is the shopper's pet.",
  );
  const inkOnly = notes?.inkOnly === true;
  const storedBase = (settings.basePrompt || "").trim() || MY_PET_DEFAULT_BASE_PROMPT;
  const base = inkOnly ? stripMyPetBasePromptCoatColourRule(storedBase) : storedBase;
  push("base-prompt", "Base prompt", "My Pet settings page", base);
  if (inkOnly) {
    push("ink-only", "Ink only", "Source design Ink only switch", MY_PET_INK_ONLY_INSTRUCTION);
  }
  const kept = notes?.keepElements?.trim() || "";
  if (kept) {
    push(
      "keep-elements",
      "Keep elements",
      "Source design keep-elements note",
      `KEEP ELEMENTS: ${kept} This design's keep-elements note overrides any instruction that says no outline, no stroke, or no border, including the print rules below. Each listed element is part of the artwork and stays exactly as in Image 1. Wording listed in this note stays exact, in the stated position. Missing or different lettering is not allowed.`,
    );
  }
  const tweak = isMyPetArtStyle(candidate.artStyle) ? settings.styleTweaks?.[candidate.artStyle] : undefined;
  if (tweak && tweak.trim()) {
    push("style-tweak", "Per-style tweak", `My Pet settings · ${candidate.artStyle}`, tweak.trim());
  }
  const designNotes = notes?.designNotes?.trim() || "";
  if (designNotes) {
    const handle = notes?.sourceDesignHandle?.trim();
    push(
      "design-notes",
      "Per-design extra instructions",
      handle
        ? `Source design ${handle} (saved on the design record)`
        : "Source design extra instructions (saved on the design record)",
      `Design-specific instructions: ${designNotes}`,
    );
  }
  const details: string[] = [];
  details.push("Draw the shopper's pet from Image 2. Do not keep the breed or species shown in Image 1.");
  if (candidate.artStyle?.trim()) details.push(`Style: ${candidate.artStyle.trim()}.`);
  if (candidate.punchline?.trim()) details.push(`Wording stays exactly: "${candidate.punchline.trim()}".`);
  if (details.length) {
    push("design-details", "Design details", "App wrapper · style and exact wording", details.join(" "));
  }
  push(
    "locked-expression",
    "Locked expression rule",
    "App locked rule",
    inkOnly ? inkOnlyExpressionRule() : MY_PET_LOCKED_EXPRESSION_RULE,
  );
  push(
    "locked-identity",
    "Locked identity rule",
    "App locked rule",
    inkOnly ? inkOnlyIdentityRule() : MY_PET_LOCKED_IDENTITY_RULE,
  );
  const pose = notes?.poseNote?.trim() || "";
  if (pose) {
    const colouring = inkOnly
      ? "in the original artwork's ink colour(s)"
      : "in the shopper's pet's colouring";
    push(
      "design-pose",
      "Design pose",
      "Source design pose note",
      `DESIGN POSE: ${pose} Draw only those visible parts, ${colouring}. Do not invent a head, leg, paw, ear, or tail that this pose says is hidden.`,
    );
  }
  const pet = notes?.petDescription?.trim() || "";
  if (pet) {
    const coatFollow = inkOnly
      ? "follow this breed. Coat colour follows the ink-only rule"
      : "follow this breed and coat";
    push(
      "shopper-pet",
      "Shopper's pet",
      "Vision read of the shopper photo",
      `SHOPPER'S PET: ${pet} Unseen parts, when the design pose shows them, ${coatFollow}. Do not copy the photo's expression.`,
    );
  }
  push("locked-print", "Locked print rules", "App locked rule", MY_PET_LOCKED_PRINT_RULES);
  return { prompt: parts.map((part) => part.text).join(" "), parts };
}

export function buildMyPetPrompt(
  settings: Pick<MyPetSettings, "basePrompt" | "styleTweaks">,
  candidate: CandidateDetailsForPrompt,
  notes?: MyPetPromptNotes,
): string {
  return assembleMyPetPrompt(settings, candidate, notes).prompt;
}

/**
 * Shops where the My Pet settings page is visible. Petposterous only today;
 * opening it to a merchant later is adding a domain here (or
 * MY_PET_SETTINGS_SHOP_DOMAINS), not a rewrite.
 */
// Staging store that Petposterous catalogue products publish into (matches
// STAGING_SHOP in server/catalogue-{bulk-import,publish,colour-order}.ts and
// STAGING_STORE_HANDLE in shared/themeEditorUrl.ts).
const BUILTIN_MY_PET_SETTINGS_SHOPS = [
  "ai-art-studio-staging.myshopify.com",
  "h7epay-gh.myshopify.com",
  "petstage.myshopify.com",
] as const;

export function collectMyPetSettingsShopDomains(env: Record<string, string | undefined> = process.env): Set<string> {
  const domains = new Set<string>(BUILTIN_MY_PET_SETTINGS_SHOPS);
  for (const part of String(env.MY_PET_SETTINGS_SHOP_DOMAINS || "").split(",")) {
    const t = part.trim().toLowerCase();
    if (t.endsWith(".myshopify.com")) domains.add(t);
  }
  return domains;
}

export function isMyPetSettingsShop(
  shopDomain: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const shop = String(shopDomain || "").trim().toLowerCase();
  if (!shop) return false;
  return collectMyPetSettingsShopDomains(env).has(shop);
}

export type MyPetCapCheckInput = {
  /** Generations already used by this shopper on this product (cookie-scoped). */
  perListingCount: number;
  /** Generations already used by this shopper today, across the store (cookie-scoped). */
  dailyCount: number;
  /** True once this shopper gave an email on this product. */
  hasEmailBonus: boolean;
  caps: MyPetCaps;
};

export type MyPetCapResult =
  | { allowed: true }
  | { allowed: false; reason: "listing_cap" | "daily_cap"; message: string };

/** Friendly, never an error state — shown in place of the generate button. */
export function evaluateMyPetCap(input: MyPetCapCheckInput): MyPetCapResult {
  const listingLimit = input.caps.perListing + (input.hasEmailBonus ? input.caps.emailBonus : 0);
  if (input.dailyCount >= input.caps.perDay) {
    return {
      allowed: false,
      reason: "daily_cap",
      message: "You've used up today's My Pet tries — come back tomorrow for more!",
    };
  }
  if (input.perListingCount >= listingLimit) {
    return {
      allowed: false,
      reason: "listing_cap",
      message: input.hasEmailBonus
        ? "You've used all your My Pet tries on this design."
        // Polish E — reframe from transactional "give us your email" to brand-
        // appropriate newsletter opt-in. The mechanic is the same (email
        // submission grants +emailBonus attempts) but the ask reads as a
        // signup-with-benefits rather than a paywall squeeze.
        : "Sign up to the Petposterous Press for 2 more custom designs. Exclusive deals and early access to new products included.",
    };
  }
  return { allowed: true };
}
