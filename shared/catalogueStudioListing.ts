/**
 * Design Studio listing submit.
 * Each ticked product type is its own job. The job row key is the candidate id
 * plus that type, so a second type is not dropped while the first is still running.
 */

export type ListingTickType = { id: number; published?: boolean };

export function listingJobKey(candidateId: string, productTypeId: number): string {
  return `${candidateId}:${productTypeId}`;
}

export function parseListingJobKey(key: string): { candidateId: string; productTypeId: number | null } {
  const at = key.lastIndexOf(":");
  if (at <= 0) return { candidateId: key, productTypeId: null };
  const typeId = Number(key.slice(at + 1));
  if (!Number.isInteger(typeId) || typeId <= 0) return { candidateId: key, productTypeId: null };
  return { candidateId: key.slice(0, at), productTypeId: typeId };
}

/** Types the operator has ticked, that are not already published, and that have at least one colour. */
export function tickedListingTypeIds(
  types: ListingTickType[],
  ticks: Record<number, boolean>,
  colours: Record<number, string[]>,
): number[] {
  return types
    .filter((type) => !type.published && ticks[type.id] === true && (colours[type.id] || []).length > 0)
    .map((type) => type.id);
}

/** Flip one product's tick. A missing tick is off, so the first click turns it on. */
export function listingTickAfterToggle(
  ticks: Record<number, boolean>,
  typeId: number,
): Record<number, boolean> {
  return { ...ticks, [typeId]: ticks[typeId] !== true };
}

/**
 * Product type ids the publish request asked for.
 * A missing or empty targets list submits nothing. The body's productTypeId is not a substitute.
 */
export function requestedListingTypeIds(body: { targets?: unknown; productTypeId?: unknown } | null | undefined): number[] {
  const rows = Array.isArray(body?.targets) ? body.targets : [];
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const row of rows) {
    const id = Number((row as { productTypeId?: unknown } | null)?.productTypeId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}
