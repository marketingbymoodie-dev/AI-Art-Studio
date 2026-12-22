export type ShirtKind = "softstyle" | "comfort";

export type ShirtListing = {
  title: string;
  productType: string;
  shopifyProductId: string;
  status: string;
};

const CUSTOM_TITLES = new Set([
  "custom unisex softstyle t shirt",
  "custom unisex garment dyed t shirt",
]);

function norm(value: string): string {
  return String(value || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Custom base products and cart shadow products stay unpaired. */
export function complementaryShirtExcluded(title: string): boolean {
  const trimmed = String(title || "").trim();
  if (trimmed.startsWith("Custom Design")) return true;
  return CUSTOM_TITLES.has(norm(trimmed));
}

export function complementaryShirtKind(productType: string, title: string): ShirtKind | null {
  const type = norm(productType);
  const name = norm(title);
  const soft = /softstyle/.test(type) || /softstyle/.test(name);
  const comfort = /garment dyed|comfort colors|comfort colour/.test(type) || /garment dyed|comfort colors/.test(name);
  if (soft === comfort) return null;
  return soft ? "softstyle" : "comfort";
}

/** Design name shared by "Achoo! Softstyle Tee" and "Achoo! Heavyweight Tee". */
export function complementaryDesignKey(title: string): string {
  let name = norm(title);
  const suffixes = [
    "lighter softstyle tee",
    "softstyle tee",
    "softstyle t shirt",
    "garment dyed t shirt",
    "garment dyed tee",
    "heavyweight tee",
    "t shirt",
    "tee",
  ];
  for (const suffix of suffixes) {
    if (name.endsWith(` ${suffix}`) || name === suffix) {
      name = name.slice(0, name.length - suffix.length).trim();
      break;
    }
  }
  return name;
}

function active(status: string): boolean {
  return String(status || "").trim().toLowerCase() === "active";
}

/** The other shirt of the same design, when exactly one active listing matches. */
export function complementaryPartner(current: ShirtListing, listings: ShirtListing[]): ShirtListing | null {
  if (!active(current.status) || complementaryShirtExcluded(current.title)) return null;
  const kind = complementaryShirtKind(current.productType, current.title);
  const key = complementaryDesignKey(current.title);
  const ownId = String(current.shopifyProductId || "").replace(/\D/g, "");
  if (!kind || !key || !ownId) return null;
  const matches = listings.filter((listing) => {
    const id = String(listing.shopifyProductId || "").replace(/\D/g, "");
    if (!id || id === ownId || !active(listing.status) || complementaryShirtExcluded(listing.title)) return false;
    const other = complementaryShirtKind(listing.productType, listing.title);
    return other && other !== kind && complementaryDesignKey(listing.title) === key;
  });
  return matches.length === 1 ? matches[0] : null;
}
