/** Shopify tag stamped on a My Pet Custom Design shadow. */
export function myPetSourceTag(handle: string): string {
  return `source:${String(handle || "").trim()}`;
}

/** Generation job id is the first segment of a My Pet shadow design id. */
export function jobIdFromMyPetShadowDesignId(designId: string): string {
  return String(designId || "").split("::")[0] || "";
}
