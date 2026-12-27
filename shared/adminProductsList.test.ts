import { describe, expect, it } from "vitest";
import {
  adminProductsQueryString,
  filterAdminProductListings,
  paginateAdminProductListings,
  parseAdminProductsQuery,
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
});
