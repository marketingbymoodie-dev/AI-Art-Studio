import { apparelSizeRank, sortCatalogueColours } from "./flywheelPromote";

/**
 * What the Studio publish button still has to do for one product type.
 * A listing already stored for that type is finished. A stored print file,
 * listing description, or mockup for that type is not repeated.
 */

/** How often a running publish shows it is still alive, and how long before another process may take it. */
export const CATALOGUE_PUBLISH_HEARTBEAT_MS = 15_000;
export const CATALOGUE_PUBLISH_STALE_MS = 45_000;

export function catalogueJobHeartbeatIsStale(
  updatedAt: Date | string | number,
  now = Date.now(),
  staleMs = CATALOGUE_PUBLISH_STALE_MS,
): boolean {
  const at = new Date(updatedAt).getTime();
  return Number.isFinite(at) && now - at >= staleMs;
}

export type CatalogueExternalIds = { printifyProductId?: string; shopifyProductId?: string };

export function readCatalogueExternalId(current: unknown, productTypeId: number): CatalogueExternalIds {
  const stored = current && typeof current === "object" && !Array.isArray(current) ? current as Record<string, unknown> : {};
  const value = stored[String(productTypeId)];
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const row = value as CatalogueExternalIds;
  return {
    ...(row.printifyProductId ? { printifyProductId: String(row.printifyProductId) } : {}),
    ...(row.shopifyProductId ? { shopifyProductId: String(row.shopifyProductId) } : {}),
  };
}

/** Keep every other product type. A later id for this type replaces only that id. */
export function mergeCatalogueExternalIds(
  current: unknown,
  productTypeId: number,
  patch: CatalogueExternalIds,
): Record<string, CatalogueExternalIds> {
  const stored = current && typeof current === "object" && !Array.isArray(current) ? current as Record<string, unknown> : {};
  const out: Record<string, CatalogueExternalIds> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (!/^\d+$/.test(key)) continue;
    const row = readCatalogueExternalId({ [key]: value }, Number(key));
    if (row.printifyProductId || row.shopifyProductId) out[key] = row;
  }
  const key = String(productTypeId);
  const next = { ...(out[key] || {}) };
  if (patch.printifyProductId) next.printifyProductId = String(patch.printifyProductId);
  if (patch.shopifyProductId) next.shopifyProductId = String(patch.shopifyProductId);
  if (next.printifyProductId || next.shopifyProductId) out[key] = next;
  return out;
}

/** Colour names to tick for one product type. A missing list is every offered colour. An empty list stays empty. */
export function publishColourNames(saved: string[] | undefined, offered: string[]): string[] {
  if (!saved) return [...offered];
  const byKey = new Map(offered.map((name) => [name.toLowerCase(), name]));
  const seen = new Set<string>();
  const names: string[] = [];
  for (const name of saved) {
    const canonical = byKey.get(String(name || "").trim().toLowerCase());
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    names.push(canonical);
  }
  return names;
}

/** One type's saved ticks. Other types stay as they were when this patch is merged. */
export function publishColorTickPatch(productTypeId: number, names: string[]): Record<string, string[]> {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const name of names) {
    const trimmed = String(name || "").trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key) || clean.length >= 60) continue;
    seen.add(key);
    clean.push(trimmed);
  }
  return { [String(productTypeId)]: clean };
}

export function readPublishColorTicks(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const ticks: Record<string, string[]> = {};
  for (const [key, names] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d+$/.test(key) || !Array.isArray(names)) continue;
    ticks[key] = names.map((name) => String(name || "").trim()).filter(Boolean);
  }
  return ticks;
}

export function readPublishHeroColors(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const heroes: Record<string, string> = {};
  for (const [key, name] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) continue;
    const colour = String(name || "").trim();
    if (colour) heroes[key] = colour;
  }
  return heroes;
}

export function publishHeroColorPatch(productTypeId: number, colorName: string): Record<string, string> | null {
  const colour = String(colorName || "").trim();
  if (!colour) return null;
  return { [String(productTypeId)]: colour };
}

/** First selected colour in catalogue order, unless the saved colour is still selected. */
export function heroColourName(saved: string | null | undefined, selected: readonly string[]): string {
  const ordered = sortCatalogueColours(
    selected.map((name) => ({ name: String(name || "").trim() })).filter((row) => row.name),
  );
  const wanted = String(saved || "").trim().toLowerCase();
  if (wanted) {
    const match = ordered.find((row) => row.name.toLowerCase() === wanted);
    if (match) return match.name;
  }
  return ordered[0]?.name || "";
}

/**
 * Catalogue order, with the hero colour first.
 * A new listing uses this same list for the colour option, so the hero's variant is created first.
 */
export function catalogueImageOrder<T extends { name: string }>(colours: readonly T[], heroName: string | null | undefined): T[] {
  const ordered = sortCatalogueColours(colours);
  const hero = String(heroName || "").trim().toLowerCase();
  if (!hero) return ordered;
  const index = ordered.findIndex((color) => color.name.toLowerCase() === hero);
  if (index <= 0) return ordered;
  const next = ordered.slice();
  const [picked] = next.splice(index, 1);
  next.unshift(picked);
  return next;
}

/** Omitted stays on. Only an explicit false writes the My Pet metafield off. */
export function myPetMetafieldValue(enabled: boolean | null | undefined): "true" | "false" {
  return enabled === false ? "false" : "true";
}

export type PublishWorkPhase = "print" | "listing" | "mockups" | "shopify";

export const PUBLISH_PHASE_LABEL: Record<PublishWorkPhase | "done", string> = {
  print: "Preparing print file",
  listing: "Writing listing",
  mockups: "Compositing mockups",
  shopify: "Creating Shopify product",
  done: "Done",
};

export type CatalogueJobPhase = "queued" | PublishWorkPhase | "done" | "failed";

const JOB_LABEL: Record<CatalogueJobPhase, string> = {
  queued: "Queued",
  print: "Preparing print file",
  listing: "Writing listing",
  mockups: "Compositing mockups",
  shopify: "Creating Shopify product",
  done: "Done",
  failed: "Failed",
};

/** Queue text. A failure includes the reason. */
export function catalogueJobLabel(phase: string, error = ""): string {
  const label = JOB_LABEL[phase as CatalogueJobPhase] || "";
  if (phase === "failed") {
    const reason = error.replace(/\s+/g, " ").trim();
    return reason ? `Failed: ${reason}` : "Failed";
  }
  return label;
}

export function publishWork(input: {
  hasPrint: boolean;
  hasListing: boolean;
  hasMockups: boolean;
  hasProduct: boolean;
}): PublishWorkPhase[] {
  if (input.hasProduct) return [];
  const phases: PublishWorkPhase[] = [];
  if (!input.hasPrint) phases.push("print");
  if (!input.hasListing) phases.push("listing");
  if (!input.hasMockups) phases.push("mockups");
  phases.push("shopify");
  return phases;
}

/** One list for the button. Promote's wording wins when both name the same gap. */
export function publishPreflightMessages(recipeGaps: string[], blockers: string[]): string[] {
  const skip = new Set<string>();
  if (blockers.some((reason) => reason.startsWith("No colours"))) skip.add("No colours selected.");
  if (blockers.some((reason) => reason.startsWith("No mockup panel is chosen"))) skip.add("Scene is not stored.");
  return [...new Set([...recipeGaps.filter((gap) => !skip.has(gap)), ...blockers])];
}

export function formatCatalogueSpend(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  const digits = usd < 0.01 ? 4 : 2;
  return `$${usd.toFixed(digits)}`;
}

export function shopifyAdminProductUrl(shopDomain: string, productId: string): string {
  const store = String(shopDomain || "").replace(/\.myshopify\.com$/i, "");
  const id = String(productId || "").replace(/\D/g, "");
  return `https://admin.shopify.com/store/${store}/products/${id}`;
}

/** View swatch on open. The stored hero wins. The first colour is only the fallback. */
export function initialViewColour(colours: readonly string[], heroName: string | null | undefined): string {
  const names = colours.map((name) => String(name || "").trim()).filter(Boolean);
  const hero = String(heroName || "").trim().toLowerCase();
  if (hero) {
    const match = names.find((name) => name.toLowerCase() === hero);
    if (match) return match;
  }
  return names[0] || "";
}

function colourMatchKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Shopify variant id whose colour id matches the hero. Empty when the map has no such colour. */
export function variantIdForHeroColour(
  variantMap: Record<string, { colorId?: string; sizeId?: string } | null | undefined> | null | undefined,
  heroName: string,
): string {
  const wanted = colourMatchKey(heroName);
  if (!wanted || !variantMap) return "";
  const hits = Object.entries(variantMap).filter(([, row]) => colourMatchKey(String(row?.colorId || "")) === wanted);
  hits.sort((left, right) => apparelSizeRank(String(left[1]?.sizeId || "")) - apparelSizeRank(String(right[1]?.sizeId || "")));
  return String(hits[0]?.[0] || "").replace(/\D/g, "");
}

/** Admin or storefront link, with the hero variant selected. Leaves a url alone when the id is unknown. */
export function shopifyListingUrl(url: string, variantId: string | null | undefined): string {
  const id = String(variantId || "").replace(/\D/g, "");
  if (!url || !id || /[?&]variant=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}variant=${id}`;
}
