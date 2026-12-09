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
