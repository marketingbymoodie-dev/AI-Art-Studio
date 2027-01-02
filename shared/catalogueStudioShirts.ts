import { COMFORT_COLORS_BLUEPRINT_ID, SOFTSTYLE_BLUEPRINT_ID } from "./printPlacement";

export type StudioShirtRef = {
  id: number;
  name: string;
  blueprintId?: number | null;
};

/** Softstyle (blueprint 145) above Comfort Colors 1717 (blueprint 706). Other blueprints are not shirts. */
export function studioPreviewShirts<T extends StudioShirtRef>(types: readonly T[]): T[] {
  const softstyle = pickShirt(types, SOFTSTYLE_BLUEPRINT_ID, /softstyle/i);
  const comfort = pickShirt(types, COMFORT_COLORS_BLUEPRINT_ID, /comfort colors|1717/i);
  return [softstyle, comfort].filter((row): row is T => row != null);
}

function pickShirt<T extends StudioShirtRef>(
  types: readonly T[],
  blueprintId: number,
  preferredName: RegExp,
): T | null {
  const matches = types.filter((row) => Number(row.blueprintId) === blueprintId);
  if (!matches.length) return null;
  return matches.find((row) => preferredName.test(row.name)) || matches[0];
}

export function cataloguePreviewCacheKey(parts: {
  productTypeId: number;
  panelId: string;
  color: string;
  drawId: string;
  petArtwork: string;
  nonce: number;
}): string {
  return [
    parts.productTypeId,
    parts.panelId,
    parts.color,
    parts.drawId,
    parts.petArtwork,
    parts.nonce,
  ].join("\n");
}

/** Keep the garment on screen while the next colour is still downloading. */
export function shownPreviewUrl(cached: string | undefined, previous: string | null): string | null {
  return cached || previous || null;
}
