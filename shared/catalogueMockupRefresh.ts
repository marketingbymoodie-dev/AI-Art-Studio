/** Colour-scoped mockup refresh. Titles, prices, variants, and Printify stay untouched. */

export const MOCKUP_REFRESH_DEFAULT_LIMIT = 5;
export const MOCKUP_REFRESH_MAX_LIMIT = 20;

export type MockupRefreshRequest = {
  blueprintId: number;
  colour: string;
  shopifyProductId: string;
  dryRun: boolean;
  limit: number;
  offset: number;
};

export function parseMockupRefreshRequest(body: unknown): MockupRefreshRequest | { error: string } {
  const raw = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const blueprintId = Number(raw.blueprintId);
  if (!Number.isInteger(blueprintId) || blueprintId <= 0) return { error: "Choose a blueprint." };
  const colour = String(raw.colour || raw.color || "").trim();
  if (!colour) return { error: "Choose a colour." };
  const shopifyProductId = String(raw.shopifyProductId || "").replace(/\D/g, "");
  const dryRun = raw.dryRun !== false;
  const limitRaw = Number(raw.limit);
  const offsetRaw = Number(raw.offset);
  const limit = shopifyProductId
    ? 1
    : Math.min(MOCKUP_REFRESH_MAX_LIMIT, Math.max(1, Number.isInteger(limitRaw) ? limitRaw : MOCKUP_REFRESH_DEFAULT_LIMIT));
  const offset = shopifyProductId ? 0 : Math.max(0, Number.isInteger(offsetRaw) ? offsetRaw : 0);
  return { blueprintId, colour, shopifyProductId, dryRun, limit, offset };
}

export function colourKey(name: string): string {
  return name.trim().toLowerCase();
}

export function productHasColour(
  colour: string,
  sources: Array<string | null | undefined>,
): boolean {
  const wanted = colourKey(colour);
  return sources.some((value) => colourKey(String(value || "")) === wanted);
}

export function mockupRefreshAllowed(env: { RAILWAY_ENVIRONMENT_NAME?: string } = process.env): boolean {
  return String(env.RAILWAY_ENVIRONMENT_NAME || "").trim().toLowerCase() !== "production";
}

/** Staging demo shop and petstage only. Petposterous stays on the live photographs. */
export function mockupRefreshShopAllowed(shop: string | null | undefined): boolean {
  const domain = String(shop || "").trim().toLowerCase();
  return domain === "ai-art-studio-staging.myshopify.com" || domain === "petstage.myshopify.com";
}

export function darkHeatherCorrectionAllowed(env: { RAILWAY_ENVIRONMENT_NAME?: string } = process.env): boolean {
  return mockupRefreshAllowed(env);
}
