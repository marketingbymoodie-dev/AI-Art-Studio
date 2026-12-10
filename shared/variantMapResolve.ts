export type VariantMapEntry = {
  printifyVariantId?: number | string;
  providerId?: number | string;
};

export type VariantMap = Record<string, VariantMapEntry>;

/** Normalize a color id for case-insensitive map lookups. */
function normalizeId(id: string | undefined | null): string {
  if (!id || id === "default") return "default";
  return id.toLowerCase().trim();
}

function normalizeSizeId(id: string | undefined | null): string {
  if (!id || id === "default") return "default";
  return normalizeApparelSizeId(id);
}

/**
 * Compare size/colour picks across import vs wizard id formats.
 * Catalogue activation slugs pillows as `14-x-14`; the Create Page wizard
 * extracts `14x14`; older rows use `14-14`. All three must match.
 * Apparel ids like `xl` / `2xl` are left intact (digits must sit on both
 * sides of the x). Colour slugs differ the same way (`caribbean_blue` from the
 * Printify import vs `caribbean-blue` from catalogue activation).
 */
export function normalizeSelectionId(id: string | undefined | null): string {
  if (!id) return "";
  if (id === "default") return "default";
  return normalizeApparelSizeId(String(id))
    .replace(/[_\s]+/g, "-")
    .replace(/(\d+)-*[x×]-*(\d+)/g, "$1-$2");
}

/** Canonical apparel size slug — keeps variantMap keys consistent across import paths. */
export function normalizeApparelSizeId(id: string): string {
  let s = id.toLowerCase().trim().replace(/\s+/g, "_");
  const aliases: Record<string, string> = {
    extra_large: "xl",
    "x-large": "xl",
    x_large: "xl",
    "xx-large": "2xl",
    xx_large: "2xl",
    xxlarge: "2xl",
    "xxx-large": "3xl",
    xxx_large: "3xl",
    "2_xl": "2xl",
    "3_xl": "3xl",
    "4_xl": "4xl",
    "5_xl": "5xl",
    xxl: "2xl",
    xxxl: "3xl",
    small: "s",
    medium: "m",
    large: "l",
  };
  return aliases[s] ?? s;
}

/** Build the canonical `{sizeId}:{colorId}` lookup key (case-insensitive). */
export function variantMapKey(sizeId: string | undefined | null, colorId: string | undefined | null): string {
  return `${normalizeSizeId(sizeId)}:${normalizeId(colorId)}`;
}

function hasPrintifyVariantId(entry: VariantMapEntry | undefined): boolean {
  return entry?.printifyVariantId != null && entry.printifyVariantId !== "";
}

function storedColorId(key: string): string {
  const idx = key.indexOf(":");
  return idx >= 0 ? key.slice(idx + 1) : "";
}

/**
 * Keys whose colour spelling collapses to the requested colour.
 * Null when two different stored colour ids collapse to that same token —
 * the caller must not guess which Printify variant those ids belong to.
 */
function colourSelectionKeys(
  variantMap: VariantMap,
  colorId: string | null | undefined,
): string[] | null {
  const want = normalizeSelectionId(colorId);
  if (!want || want === "default") return [];
  const storedIds = new Set<string>();
  const keys: string[] = [];
  for (const [key, entry] of Object.entries(variantMap)) {
    if (!hasPrintifyVariantId(entry)) continue;
    const stored = storedColorId(key);
    if (normalizeSelectionId(stored) !== want) continue;
    storedIds.add(stored.toLowerCase());
    keys.push(key);
  }
  if (storedIds.size > 1) return null;
  return keys;
}

function selectionHitForSize(
  variantMap: VariantMap,
  sizeId: string | undefined | null,
  colorId: string | null | undefined,
): { entry: VariantMapEntry; key: string } | null {
  const keys = colourSelectionKeys(variantMap, colorId);
  if (!keys?.length) return null;
  const size = normalizeSizeId(sizeId);
  const key = keys.find((candidate) => normalizeSizeId(candidate.split(":")[0]) === size);
  if (!key) return null;
  return { entry: variantMap[key], key };
}

/** True when an exact size+color Printify variant exists in the map. */
export function hasExactVariantMapping(
  variantMap: VariantMap | null | undefined,
  sizeId: string | undefined | null,
  colorId: string | undefined | null,
): boolean {
  if (!variantMap) return false;
  const entry = variantMap[variantMapKey(sizeId, colorId)];
  if (hasPrintifyVariantId(entry)) return true;
  return selectionHitForSize(variantMap, sizeId, colorId) != null;
}

/**
 * True when the given color appears in the variant map for ANY size.
 * Used for UI availability checks so a color isn't hidden just because the
 * currently-selected size has no mapping (e.g. XL+ sizes missing from import).
 */
export function hasVariantMappingForColor(
  variantMap: VariantMap | null | undefined,
  colorId: string | undefined | null,
): boolean {
  if (!variantMap || !colorId || colorId === "default") return false;
  const normColor = normalizeId(colorId);
  const exact = Object.keys(variantMap).some((key) => {
    return normalizeId(storedColorId(key)) === normColor && hasPrintifyVariantId(variantMap[key]);
  });
  if (exact) return true;
  const keys = colourSelectionKeys(variantMap, colorId);
  if (keys === null) return false;
  return keys.length > 0;
}

export type ResolveVariantOptions = {
  /**
   * For mockup requests only: when the exact size+color key is missing, fall
   * back to the same color at any other size.  Garment mockup photos are
   * identical across sizes so this is safe for display; do NOT use for order
   * fulfillment where the size must be exact.
   */
  allowSizeFallbackForColor?: boolean;
};

/**
 * Resolve a Printify variant for mockup / fulfillment.
 * Does not fall back to a different color when `colorId` is explicit — that
 * produced wrong-garment mockups (e.g. Red selected, grey shirt shown).
 */
export function resolveVariantFromMap(
  variantMap: VariantMap | null | undefined,
  sizeId: string | undefined | null,
  colorId: string | undefined | null,
  opts?: ResolveVariantOptions,
): { entry: VariantMapEntry; key: string } | null {
  if (!variantMap) return null;
  const size = normalizeSizeId(sizeId);
  const color = normalizeId(colorId);

  const exact = variantMap[variantMapKey(size, color)];
  if (hasPrintifyVariantId(exact)) {
    return { entry: exact, key: variantMapKey(size, color) };
  }

  const explicitColor = color !== "default";
  const selectionKeys = explicitColor ? colourSelectionKeys(variantMap, colorId) : [];
  if (selectionKeys === null) return null;
  if (selectionKeys.length) {
    const sameSize = selectionHitForSize(variantMap, size, colorId);
    if (sameSize) return sameSize;
  }

  const wantsDefaultColor = !colorId || colorId === "default";
  if (wantsDefaultColor) {
    const sizeOnly = variantMap[variantMapKey(size, "default")];
    if (sizeOnly?.printifyVariantId != null && sizeOnly.printifyVariantId !== "") {
      return { entry: sizeOnly, key: variantMapKey(size, "default") };
    }
    // AOP / size-only catalogs key a dummy Printify colour (e.g. l:white)
    // rather than l:default. Safe: the customer did not pick a colour.
    const anyForSize = resolveVariantForSizeOnly(variantMap, size);
    if (anyForSize) return anyForSize;
  }

  const wantsDefaultSize = !sizeId || sizeId === "default";
  if (wantsDefaultSize && color !== "default") {
    const colorOnly = variantMap[variantMapKey("default", color)];
    if (colorOnly?.printifyVariantId != null && colorOnly.printifyVariantId !== "") {
      return { entry: colorOnly, key: variantMapKey("default", color) };
    }
  }

  if (wantsDefaultSize && wantsDefaultColor) {
    const fallback = variantMap["default:default"];
    if (fallback?.printifyVariantId != null && fallback.printifyVariantId !== "") {
      return { entry: fallback, key: "default:default" };
    }
  }

  // Mockup-only: same color at any other size — garment photos are size-agnostic.
  if (opts?.allowSizeFallbackForColor && selectionKeys.length) {
    const key = selectionKeys[0];
    return { entry: variantMap[key], key };
  }

  return null;
}

/**
 * First variantMap entry for this size (any colour). Phone cases key models as
 * size and often carry junk Model fragments as "colour" that never match.
 */
export function resolveVariantForSizeOnly(
  variantMap: VariantMap | null | undefined,
  sizeId: string | undefined | null,
): { entry: VariantMapEntry; key: string } | null {
  if (!variantMap) return null;
  const size = normalizeSizeId(sizeId);
  if (size === "default") return null;
  for (const [key, entry] of Object.entries(variantMap)) {
    if (entry?.printifyVariantId == null || entry.printifyVariantId === "") continue;
    const [sz] = key.split(":");
    if (normalizeSizeId(sz) === size) {
      return { entry, key };
    }
  }
  return null;
}

/**
 * Loose canonical form for matching keys across the two parallel maps on a
 * product type: `variantMap` uses id-style keys (`s:heather_grey`,
 * `14-x-14:default`, legacy `14-14:default`) while `shopifyVariantIds` uses
 * display labels (`S:Black`, `14" × 14":default`). Lowercase, alias apparel
 * sizes, map × → x, strip everything non-alphanumeric, then drop an `x`
 * sitting between digit groups so all dimension spellings collapse to one
 * token (`14x14`, `14-x-14`, `14-14`, `14" × 14"` → `1414`). Safe because the
 * two maps on a product type are parallel key sets in a single size format.
 */
export function normalizeVariantKeyLoose(key: string): string {
  const idx = key.indexOf(":");
  const rawSize = idx >= 0 ? key.slice(0, idx) : key;
  const rawColor = idx >= 0 ? key.slice(idx + 1) : "default";
  const part = (raw: string, isSize: boolean): string => {
    let s = String(raw || "default").trim().toLowerCase().replace(/×/g, "x");
    if (isSize) s = normalizeApparelSizeId(s);
    s = s.replace(/[^a-z0-9]+/g, "");
    if (isSize) s = s.replace(/(\d)x(?=\d)/g, "$1");
    return s || "default";
  };
  return `${part(rawSize, true)}:${part(rawColor, false)}`;
}

/** Shopify's per-product variant limit via the GraphQL product APIs (base products). */
export const SHOPIFY_MAX_VARIANTS_PER_PRODUCT = 2048;
/** REST product create is still capped at 100 (design products are created via REST). */
export const SHOPIFY_REST_MAX_VARIANTS_PER_PRODUCT = 100;

/** Count variantMap entries that match the merchant's selected size/color filters. */
export function countActiveVariantMapKeys(
  variantMap: VariantMap | Record<string, VariantMapEntry> | null | undefined,
  selectedSizeIds?: string[] | null,
  selectedColorIds?: string[] | null,
): number {
  if (!variantMap) return 0;
  const sizeSet = selectedSizeIds?.length
    ? new Set(selectedSizeIds.map((id) => normalizeSizeId(id)))
    : null;
  const colorSet = selectedColorIds?.length
    ? new Set(selectedColorIds.map((id) => normalizeId(id)))
    : null;
  let count = 0;
  for (const key of Object.keys(variantMap)) {
    const [sizeId, colorId = "default"] = key.split(":");
    if (sizeSet && !sizeSet.has(normalizeSizeId(sizeId))) continue;
    if (colorSet && !colorSet.has(normalizeId(colorId))) continue;
    count++;
  }
  return count;
}

/**
 * Trim size/color picks so the active variantMap count stays within Shopify's
 * per-product variant limit. Prefers keeping all sizes and dropping colors from
 * the end of the list; if still over, trims sizes from the end too.
 * Used by Setup → Activate (no variant picker UI).
 */
export function capVariantSelectionForShopifyLimit(
  sizeIds: string[],
  colorIds: string[],
  variantMap: VariantMap | Record<string, VariantMapEntry> | null | undefined,
  max: number = SHOPIFY_MAX_VARIANTS_PER_PRODUCT,
): { sizeIds: string[]; colorIds: string[]; variantCount: number; capped: boolean } {
  let sizes = sizeIds.filter(Boolean);
  let colors = colorIds.filter(Boolean);
  if (sizes.length === 0) sizes = ["default"];
  if (colors.length === 0) colors = ["default"];

  let variantCount = countActiveVariantMapKeys(variantMap, sizes, colors);
  if (variantCount <= max) {
    return { sizeIds: sizes, colorIds: colors, variantCount, capped: false };
  }

  while (colors.length > 1 && countActiveVariantMapKeys(variantMap, sizes, colors) > max) {
    colors = colors.slice(0, -1);
  }
  variantCount = countActiveVariantMapKeys(variantMap, sizes, colors);
  if (variantCount <= max) {
    return { sizeIds: sizes, colorIds: colors, variantCount, capped: true };
  }

  while (sizes.length > 1 && countActiveVariantMapKeys(variantMap, sizes, colors) > max) {
    sizes = sizes.slice(0, -1);
  }
  variantCount = countActiveVariantMapKeys(variantMap, sizes, colors);
  return { sizeIds: sizes, colorIds: colors, variantCount, capped: true };
}
