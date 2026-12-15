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

/**
 * A mockup URL belongs to this line only when the line itself was stamped
 * with a design title, a generation job, or a My Pet render. A URL copied
 * onto a catalogue add is not one of those.
 */
export function lineOwnsDesignMockup(
  props: Record<string, string | undefined> | null | undefined,
): boolean {
  const bag = props || {};
  return Boolean(
    String(bag._design_id || "").trim() ||
      String(bag._appai_job_id || "").trim() ||
      String(bag._appai_my_pet_render_id || "").trim(),
  );
}

/** Shopify product title plus the variant, e.g. "Story Time Softstyle — Military Green". */
export function catalogueLineTitle(input: {
  title?: unknown;
  name?: unknown;
  variantTitle?: unknown;
}): string | null {
  const product = String(input.title || input.name || "").trim();
  let variant = String(input.variantTitle || "").trim();
  if (variant.toLowerCase() === "default title") variant = "";
  if (product && variant && !product.toLowerCase().includes(variant.toLowerCase())) {
    return `${product} — ${variant}`;
  }
  return product || variant || null;
}

/**
 * What to store when the order is paid. My Pet lines keep their stamped title
 * and mockup. Catalogue lines use the Shopify title, and a variant image
 * instead of a mockup URL that belongs to another line.
 */
export function designFieldsForRecordedLine(input: {
  props: Record<string, string | undefined> | null | undefined;
  title?: unknown;
  name?: unknown;
  variantTitle?: unknown;
  variantImageUrl?: unknown;
}): OrderLineDesign {
  const fromProps = designFieldsFromLineProperties(input.props);
  const owns = lineOwnsDesignMockup(input.props);
  const variantImage = httpsUrlOrNull(input.variantImageUrl);
  return {
    designTitle: fromProps.designTitle || catalogueLineTitle(input),
    mockupUrl: owns ? fromProps.mockupUrl || variantImage : variantImage,
    myPetRenderId: owns ? fromProps.myPetRenderId : null,
  };
}

/** Fee lines are stored for payout math. The design breakdown does not list them. */
export function includeLineInDesignBreakdown(line: { payoutEligible?: boolean | null }): boolean {
  return line.payoutEligible !== false;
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
