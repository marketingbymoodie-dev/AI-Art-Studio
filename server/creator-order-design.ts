/**
 * Which design sold on a creator order line.
 * The storefront stamps this on the Shopify line: _design_id is the title
 * (for example "My Pet — Pen Ink"), plus the render id and mockup URL.
 */

export type OrderLineDesign = {
  designTitle: string | null;
  mockupUrl: string | null;
  myPetRenderId: string | null;
};

export function httpsUrlOrNull(value: unknown): string | null {
  const url = String(value || "").trim();
  return url.startsWith("https://") ? url : null;
}

export function designFieldsFromLineProperties(
  props: Record<string, string | undefined> | null | undefined,
): OrderLineDesign {
  const bag = props || {};
  const title = String(bag._design_id || "").trim();
  const renderId = String(bag._appai_my_pet_render_id || "").trim();
  return {
    designTitle: title || null,
    mockupUrl: httpsUrlOrNull(bag._mockup_url),
    myPetRenderId: renderId || null,
  };
}

/** "pen-ink" → "My Pet — Pen Ink". Matches the label stamped at add to cart. */
export function designTitleFromArtStyle(artStyle: unknown): string | null {
  const style = String(artStyle || "").trim();
  if (!style) return null;
  const pretty = style
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return pretty ? `My Pet — ${pretty}` : null;
}

export function renderIdFromDesignState(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const id = String((state as { renderId?: unknown }).renderId || "").trim();
  return id || null;
}

/** Title for an order line recorded before the design columns existed. */
export function designTitleFromStoredState(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const row = state as { artStyle?: unknown; punchline?: unknown; source?: unknown; title?: unknown };
  const fromStyle = designTitleFromArtStyle(row.artStyle);
  if (fromStyle) return fromStyle;
  const punchline = String(row.punchline || "").trim();
  if (punchline) return `My Pet — ${punchline}`;
  if (row.source === "my-pet") return "My Pet";
  const title = String(row.title || "").trim();
  return title || null;
}
