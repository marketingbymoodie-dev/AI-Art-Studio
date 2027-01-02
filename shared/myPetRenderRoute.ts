/**
 * My Pet render-route selection. Separate from style_presets Generation Model.
 *
 * Platform default is Replicate Sunburst, matching the previous hard-coded path.
 * Ideogram is selectable, never a default. It has no transparency input, so it
 * only runs when the design already has real alpha.
 */

export const MY_PET_RENDER_PROVIDERS = ["openai", "replicate"] as const;
export type MyPetRenderProvider = (typeof MY_PET_RENDER_PROVIDERS)[number];

export const MY_PET_RENDER_MODELS = ["sunburst", "nano-banana-2", "ideogram"] as const;
export type MyPetRenderModel = (typeof MY_PET_RENDER_MODELS)[number];

export type MyPetRenderRoute = {
  provider: MyPetRenderProvider;
  model: MyPetRenderModel;
};

export type MyPetRenderChoiceLevel = "listing" | "style" | "shop" | "platform";

export type MyPetResolvedRenderRoute = MyPetRenderRoute & {
  modelSlug: string;
  choiceLevel: MyPetRenderChoiceLevel;
  transparentCapable: boolean;
};

export type MyPetStyleRenderRoutes = Record<string, MyPetRenderRoute>;

export const MY_PET_PLATFORM_RENDER_ROUTE: MyPetRenderRoute = {
  provider: "replicate",
  model: "sunburst",
};

export const MY_PET_NB2_APPAREL_REASON =
  "Nano Banana 2 cannot return a transparent background, so it cannot be used for apparel.";

const SELECTOR_SHOPS = [
  "ai-art-studio-staging.myshopify.com",
  "h7epay-gh.myshopify.com",
  "petstage.myshopify.com",
] as const;

const MODELS_BY_PROVIDER: Record<MyPetRenderProvider, readonly MyPetRenderModel[]> = {
  openai: ["sunburst"],
  replicate: ["sunburst", "nano-banana-2", "ideogram"],
};

const MODEL_SLUGS: Record<MyPetRenderProvider, Partial<Record<MyPetRenderModel, string>>> = {
  openai: { sunburst: "gpt-image-2.5-sunburst" },
  replicate: {
    sunburst: "openai/gpt-image-2.5-sunburst",
    "nano-banana-2": "google/nano-banana-2",
    ideogram: "ideogram-ai/ideogram-4-6",
  },
};

export const MY_PET_IDEOGRAM_SIZE = "source";
export const MY_PET_IDEOGRAM_QUALITY = "medium";
export const MY_PET_IDEOGRAM_NO_ALPHA_REASON =
  "Ideogram needs a design with a real transparent background. This artwork has no real alpha, so it was not sent.";
export const MY_PET_IDEOGRAM_OPAQUE_REASON =
  "Ideogram returned an opaque image. The result was rejected.";

export function isMyPetRenderRouteShop(shopDomain: string | null | undefined): boolean {
  const shop = String(shopDomain || "").trim().toLowerCase();
  return (SELECTOR_SHOPS as readonly string[]).includes(shop);
}

export function isMyPetRenderProvider(value: unknown): value is MyPetRenderProvider {
  return MY_PET_RENDER_PROVIDERS.includes(String(value) as MyPetRenderProvider);
}

export function isMyPetRenderModel(value: unknown): value is MyPetRenderModel {
  return MY_PET_RENDER_MODELS.includes(String(value) as MyPetRenderModel);
}

export function modelsForMyPetProvider(provider: MyPetRenderProvider): readonly MyPetRenderModel[] {
  return MODELS_BY_PROVIDER[provider];
}

export function myPetRenderModelSlug(route: MyPetRenderRoute): string {
  const slug = MODEL_SLUGS[route.provider]?.[route.model];
  if (!slug) throw new Error(`No My Pet model slug for ${route.provider}/${route.model}`);
  return slug;
}

export function isMyPetTransparentRoute(route: MyPetRenderRoute): boolean {
  return !(route.provider === "replicate" && route.model === "nano-banana-2");
}

export function isMyPetIdeogramRoute(route: Pick<MyPetRenderRoute, "provider" | "model">): boolean {
  return route.provider === "replicate" && route.model === "ideogram";
}

export function isMyPetApparelFamily(productFamily: string | null | undefined): boolean {
  const family = String(productFamily || "").trim().toLowerCase();
  return !family || family === "apparel";
}

export function parseMyPetRenderRoute(raw: unknown): MyPetRenderRoute | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const provider = String(row.provider || "").trim().toLowerCase();
  const model = String(row.model || "").trim().toLowerCase();
  if (!isMyPetRenderProvider(provider) || !isMyPetRenderModel(model)) return null;
  if (!MODELS_BY_PROVIDER[provider].includes(model)) return null;
  return { provider, model };
}

export function sanitizeMyPetShopRenderRoute(raw: unknown, fallback: MyPetRenderRoute = MY_PET_PLATFORM_RENDER_ROUTE): MyPetRenderRoute {
  return parseMyPetRenderRoute(raw) ?? fallback;
}

export function sanitizeMyPetStyleRenderRoutes(raw: unknown): MyPetStyleRenderRoutes {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: MyPetStyleRenderRoutes = {};
  for (const [style, value] of Object.entries(input)) {
    const key = String(style || "").trim();
    if (!key) continue;
    const route = parseMyPetRenderRoute(value);
    if (route) out[key] = route;
  }
  return out;
}

export function listingOverrideFromColumns(
  provider: string | null | undefined,
  model: string | null | undefined,
): MyPetRenderRoute | null {
  if (!provider && !model) return null;
  return parseMyPetRenderRoute({ provider, model });
}

export function resolveMyPetRenderRoute(input: {
  shopDomain: string;
  listingProvider?: string | null;
  listingModel?: string | null;
  artStyle?: string | null;
  shopRoute?: MyPetRenderRoute | null;
  styleRoutes?: MyPetStyleRenderRoutes | null;
}): MyPetResolvedRenderRoute {
  const selectorShop = isMyPetRenderRouteShop(input.shopDomain);
  let route = MY_PET_PLATFORM_RENDER_ROUTE;
  let choiceLevel: MyPetRenderChoiceLevel = "platform";

  if (selectorShop) {
    const listing = listingOverrideFromColumns(input.listingProvider, input.listingModel);
    const styleKey = String(input.artStyle || "").trim();
    const style = styleKey ? parseMyPetRenderRoute(input.styleRoutes?.[styleKey]) : null;
    const shop = parseMyPetRenderRoute(input.shopRoute);
    if (listing) {
      route = listing;
      choiceLevel = "listing";
    } else if (style) {
      route = style;
      choiceLevel = "style";
    } else if (shop) {
      route = shop;
      choiceLevel = "shop";
    }
  }

  return {
    ...route,
    modelSlug: myPetRenderModelSlug(route),
    choiceLevel,
    transparentCapable: isMyPetTransparentRoute(route),
  };
}

export function assertMyPetRouteAllowed(route: MyPetRenderRoute, productFamily: string | null | undefined): void {
  if (!isMyPetTransparentRoute(route) && isMyPetApparelFamily(productFamily)) {
    throw new Error(MY_PET_NB2_APPAREL_REASON);
  }
}

export function capMyPetQualityForShop(
  shopDomain: string,
  quality: "low" | "medium" | "high",
): "low" | "medium" | "high" {
  if (isMyPetRenderRouteShop(shopDomain)) return quality;
  return quality === "high" ? "medium" : quality;
}

