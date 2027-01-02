/** My Pet Settings product list: page size, page number, and My Pet filter live in the URL. */

export const ADMIN_PRODUCTS_PAGE_SIZES = [25, 50, 100] as const;
export type AdminProductsPageSize = (typeof ADMIN_PRODUCTS_PAGE_SIZES)[number];
export const ADMIN_PRODUCTS_DEFAULT_PAGE_SIZE: AdminProductsPageSize = 50;

export type AdminProductsMyPetFilter = "all" | "enabled" | "disabled";

export type AdminProductsQuery = {
  page: number;
  size: AdminProductsPageSize;
  myPet: AdminProductsMyPetFilter;
};

export function parseAdminProductsQuery(search: string): AdminProductsQuery {
  const raw = String(search || "");
  const params = new URLSearchParams(raw.startsWith("?") ? raw.slice(1) : raw);
  const sizeRaw = Number(params.get("size"));
  const size = (ADMIN_PRODUCTS_PAGE_SIZES as readonly number[]).includes(sizeRaw)
    ? sizeRaw as AdminProductsPageSize
    : ADMIN_PRODUCTS_DEFAULT_PAGE_SIZE;
  const pageRaw = Number(params.get("page"));
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const myPetRaw = String(params.get("myPet") || "").trim().toLowerCase();
  const myPet: AdminProductsMyPetFilter =
    myPetRaw === "enabled" || myPetRaw === "disabled" ? myPetRaw : "all";
  return { page, size, myPet };
}

export function adminProductsQueryString(query: AdminProductsQuery): string {
  const params = new URLSearchParams();
  params.set("page", String(Math.max(1, query.page)));
  params.set("size", String(query.size));
  if (query.myPet !== "all") params.set("myPet", query.myPet);
  return params.toString();
}

export function listingMyPetEnabled(myPetEnabled: boolean | null | undefined): boolean {
  return myPetEnabled !== false;
}

export function filterAdminProductListings<T extends { myPetEnabled?: boolean | null }>(
  rows: T[],
  myPet: AdminProductsMyPetFilter,
): T[] {
  if (myPet === "enabled") return rows.filter((row) => listingMyPetEnabled(row.myPetEnabled));
  if (myPet === "disabled") return rows.filter((row) => !listingMyPetEnabled(row.myPetEnabled));
  return rows;
}

/** Case-insensitive match on design title or handle. Blank query leaves the list unchanged. */
export function searchAdminProductListings<T extends { title?: string | null; handle?: string | null }>(
  rows: T[],
  query: string,
): T[] {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => {
    const title = String(row.title || "").toLowerCase();
    const handle = String(row.handle || "").toLowerCase();
    return title.includes(needle) || handle.includes(needle);
  });
}

export function paginateAdminProductListings<T>(
  rows: T[],
  page: number,
  size: number,
): { page: number; pages: number; total: number; rows: T[] } {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size) || 1);
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * size;
  return { page: current, pages, total, rows: rows.slice(start, start + size) };
}
