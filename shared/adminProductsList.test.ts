import { describe, expect, it } from "vitest";
import {
  adminProductsQueryString,
  filterAdminProductListings,
  paginateAdminProductListings,
  parseAdminProductsQuery,
  searchAdminProductListings,
} from "./adminProductsList";

describe("admin products list query", () => {
  it("defaults to page 1, size 50, and My Pet all", () => {
    expect(parseAdminProductsQuery("")).toEqual({ page: 1, size: 50, myPet: "all" });
    expect(parseAdminProductsQuery("?page=2&size=25&myPet=enabled")).toEqual({
      page: 2,
      size: 25,
      myPet: "enabled",
    });
    expect(parseAdminProductsQuery("page=0&size=12&myPet=maybe")).toEqual({
      page: 1,
      size: 50,
      myPet: "all",
    });
  });

  it("writes page and size, and omits the default My Pet filter", () => {
    expect(adminProductsQueryString({ page: 2, size: 50, myPet: "all" })).toBe("page=2&size=50");
    expect(adminProductsQueryString({ page: 1, size: 100, myPet: "disabled" })).toBe("page=1&size=100&myPet=disabled");
  });

  it("filters by the listing My Pet flag and pages the filtered set", () => {
    const rows = [
      { id: "a", myPetEnabled: true },
      { id: "b", myPetEnabled: false },
      { id: "c", myPetEnabled: true },
    ];
    expect(filterAdminProductListings(rows, "enabled").map((row) => row.id)).toEqual(["a", "c"]);
    expect(filterAdminProductListings(rows, "disabled").map((row) => row.id)).toEqual(["b"]);
    const page = paginateAdminProductListings(filterAdminProductListings(rows, "enabled"), 1, 1);
    expect(page).toEqual({ page: 1, pages: 2, total: 2, rows: [{ id: "a", myPetEnabled: true }] });
  });

  it("searches title and handle, then pages the combined My Pet filter", () => {
    const rows = [
      { id: "a", title: "Nice Socks What Flavor Softstyle Tee", handle: "nice-socks-what-flavor-softstyle", myPetEnabled: true },
      { id: "b", title: "I Just Work Here T-shirt", handle: "i-just-work-here", myPetEnabled: false },
      { id: "c", title: "Letting Go Softstyle Tee", handle: "letting-go-softstyle-tee-softstyle", myPetEnabled: true },
    ];
    expect(searchAdminProductListings(rows, "SOCKS").map((row) => row.id)).toEqual(["a"]);
    expect(searchAdminProductListings(rows, "i-just-work").map((row) => row.id)).toEqual(["b"]);
    const combined = searchAdminProductListings(filterAdminProductListings(rows, "enabled"), "softstyle");
    expect(combined.map((row) => row.id)).toEqual(["a", "c"]);
    const page = paginateAdminProductListings(combined, 1, 1);
    expect(page.total).toBe(2);
    expect(page.pages).toBe(2);
  });
});
