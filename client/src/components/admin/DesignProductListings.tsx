import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { apiFetch } from "@/lib/queryClient";
import {
  ADMIN_PRODUCTS_PAGE_SIZES,
  adminProductsQueryString,
  filterAdminProductListings,
  listingMyPetEnabled,
  paginateAdminProductListings,
  parseAdminProductsQuery,
  type AdminProductsMyPetFilter,
  type AdminProductsPageSize,
} from "@shared/adminProductsList";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type DesignProductListing = {
  id: string;
  title: string;
  shopifyProductId: string | null;
  status: string;
  myPetEnabled?: boolean | null;
};

export default function DesignProductListings() {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const query = parseAdminProductsQuery(search);

  const { data, isLoading, isError } = useQuery<{ products: DesignProductListing[] }>({
    queryKey: ["/api/admin/my-pet-settings/products", "products-page"],
    queryFn: async () => {
      const res = await apiFetch("/api/admin/my-pet-settings/products");
      if (res.status === 403) return { products: [] };
      if (!res.ok) throw new Error("Could not load listings");
      return res.json();
    },
  });

  const listings = useMemo(() => {
    const rows = [...(data?.products ?? [])].sort((a, b) => a.title.localeCompare(b.title));
    return filterAdminProductListings(rows, query.myPet);
  }, [data?.products, query.myPet]);

  const page = paginateAdminProductListings(listings, query.page, query.size);

  function writeQuery(next: { page?: number; size?: AdminProductsPageSize; myPet?: AdminProductsMyPetFilter }) {
    const merged = {
      page: next.page ?? query.page,
      size: next.size ?? query.size,
      myPet: next.myPet ?? query.myPet,
    };
    setLocation(`/admin/products?${adminProductsQueryString(merged)}`);
  }

  if (!isLoading && !isError && (data?.products?.length ?? 0) === 0) return null;

  return (
    <Card data-testid="design-product-listings">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Published listings</CardTitle>
        <CardDescription>
          Design products on this store. Pagination and the My Pet filter stay in the page URL.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            My Pet
            <Select
              value={query.myPet}
              onValueChange={(value) => writeQuery({ myPet: value as AdminProductsMyPetFilter, page: 1 })}
            >
              <SelectTrigger className="mt-1 w-44" data-testid="products-my-pet-filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="enabled">My Pet enabled</SelectItem>
                <SelectItem value="disabled">My Pet disabled</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="text-sm">
            Page size
            <Select
              value={String(query.size)}
              onValueChange={(value) => writeQuery({ size: Number(value) as AdminProductsPageSize, page: 1 })}
            >
              <SelectTrigger className="mt-1 w-28" data-testid="products-page-size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ADMIN_PRODUCTS_PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>{size}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        </div>

        {isLoading ? <p className="text-sm text-muted-foreground">Loading listings…</p> : null}
        {isError ? <p className="text-sm">Could not load listings.</p> : null}

        {!isLoading && !isError ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground" data-testid="products-page-indicator">
                Page {page.page} of {page.pages} • {page.total} total products
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page.page <= 1}
                  onClick={() => writeQuery({ page: page.page - 1 })}
                  data-testid="products-page-prev"
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page.page >= page.pages}
                  onClick={() => writeQuery({ page: page.page + 1 })}
                  data-testid="products-page-next"
                >
                  Next
                </Button>
              </div>
            </div>
            {page.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No listings match this filter.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {page.rows.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2" data-testid={`products-listing-${row.id}`}>
                    <div className="min-w-0">
                      <p className="truncate font-medium">{row.title}</p>
                      {row.shopifyProductId ? <p className="truncate text-xs text-muted-foreground">{row.shopifyProductId}</p> : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge variant={listingMyPetEnabled(row.myPetEnabled) ? "default" : "secondary"}>
                        {listingMyPetEnabled(row.myPetEnabled) ? "My Pet on" : "My Pet off"}
                      </Badge>
                      <Badge variant="outline" className="capitalize">{row.status}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
