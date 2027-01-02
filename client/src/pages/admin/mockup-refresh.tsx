import { useState } from "react";
import { Link } from "wouter";
import AdminLayout from "@/components/admin-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, isSessionAuthError } from "@/lib/queryClient";

type RefreshProduct = {
  designProductId: string;
  shopifyProductId: string;
  title: string;
  handle: string;
  image: {
    colour: string;
    currentMediaIds: string[];
    currentAlts: string[];
    variantIds: string[];
    storedPath: string | null;
  };
  firstImageAlt: string;
  firstColour: string;
  isFirstColour: boolean;
  heroAction: string;
  error: string | null;
  changed: boolean;
};

type RefreshResult = {
  dryRun: boolean;
  mode: "refresh" | "fix-hero";
  total: number;
  offset: number;
  limit: number;
  products: RefreshProduct[];
};

export default function MockupRefreshPage() {
  const [blueprintId, setBlueprintId] = useState("145");
  const [colour, setColour] = useState("Dark Heather");
  const [shopifyProductId, setShopifyProductId] = useState("");
  const [limit, setLimit] = useState("5");
  const [offset, setOffset] = useState("0");
  const [dryRun, setDryRun] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<RefreshResult | null>(null);

  async function run(mode: "refresh" | "fix-hero") {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch("/api/platform/catalogue-studio/mockup-refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          blueprintId: Number(blueprintId),
          colour,
          shopifyProductId,
          dryRun,
          limit: Number(limit),
          offset: Number(offset),
          mode,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = String(body.error || "Mockup refresh failed");
        throw new Error(res.status === 401 || isSessionAuthError(message) ? "session expired, reload" : message);
      }
      setResult(body as RefreshResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mockup refresh failed");
    } finally {
      setBusy(false);
    }
  }

  const heroMode = result?.mode === "fix-hero";

  return (
    <AdminLayout>
      <div className="space-y-4" data-testid="mockup-refresh-page">
        <div>
          <h1 className="text-xl font-semibold">Mockup refresh</h1>
          <p className="text-sm text-muted-foreground">
            <Link href="/admin/catalogue-studio" className="underline">Design Studio</Link>
            {" · "}
            Re-renders one colour on published products. Titles, prices, variants, and Printify stay as they are.
            Fix hero image moves that colour’s mockup to position 1 only when it is the product’s first colour.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-sm">Blueprint
            <Input className="mt-1" value={blueprintId} onChange={(event) => setBlueprintId(event.target.value)} data-testid="mockup-refresh-blueprint" />
          </label>
          <label className="text-sm">Colour
            <Input className="mt-1" value={colour} onChange={(event) => setColour(event.target.value)} data-testid="mockup-refresh-colour" />
          </label>
          <label className="text-sm">Shopify product id
            <Input className="mt-1" value={shopifyProductId} onChange={(event) => setShopifyProductId(event.target.value)} placeholder="Leave empty for a batch" data-testid="mockup-refresh-product" />
          </label>
          <label className="text-sm">Batch size
            <Input className="mt-1" value={limit} onChange={(event) => setLimit(event.target.value)} data-testid="mockup-refresh-limit" />
          </label>
          <label className="text-sm">Batch offset
            <Input className="mt-1" value={offset} onChange={(event) => setOffset(event.target.value)} data-testid="mockup-refresh-offset" />
          </label>
          <label className="flex items-center gap-2 text-sm mt-6">
            <input type="checkbox" checked={dryRun} onChange={(event) => setDryRun(event.target.checked)} data-testid="mockup-refresh-dry-run" />
            Dry run
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void run("refresh")} disabled={busy} data-testid="mockup-refresh-run">
            {busy ? "Working…" : dryRun ? "List changes" : "Refresh mockups"}
          </Button>
          <Button type="button" variant="outline" onClick={() => void run("fix-hero")} disabled={busy} data-testid="mockup-refresh-fix-hero">
            {busy ? "Working…" : dryRun ? "List hero fixes" : "Fix hero image"}
          </Button>
        </div>
        {error ? <p className="text-sm text-destructive" data-testid="mockup-refresh-error">{error}</p> : null}
        {result ? (
          <div className="space-y-2" data-testid="mockup-refresh-result">
            <p className="text-sm text-muted-foreground">
              {result.dryRun ? "Dry run" : heroMode ? "Hero fix" : "Refresh"} · {result.products.length} of {result.total} matching products
              {result.total > result.limit ? ` · offset ${result.offset}` : ""}
            </p>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="p-2">Product</th>
                    <th className="p-2">Shopify id</th>
                    {heroMode ? (
                      <>
                        <th className="p-2">Current first image</th>
                        <th className="p-2">First colour</th>
                        <th className="p-2">Action</th>
                      </>
                    ) : (
                      <>
                        <th className="p-2">Images</th>
                        <th className="p-2">Variants</th>
                        <th className="p-2">Status</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {result.products.map((product) => (
                    <tr key={product.designProductId} className="border-b align-top">
                      <td className="p-2">{product.title}<div className="text-xs text-muted-foreground">{product.handle}</div></td>
                      <td className="p-2">{product.shopifyProductId}</td>
                      {heroMode ? (
                        <>
                          <td className="p-2">{product.firstImageAlt || "none"}</td>
                          <td className="p-2">{product.isFirstColour ? `yes · ${product.firstColour}` : `no · ${product.firstColour || "unknown"}`}</td>
                          <td className="p-2">{product.error || product.heroAction || (result.dryRun ? "skip" : "skipped")}</td>
                        </>
                      ) : (
                        <>
                          <td className="p-2">{product.image.currentAlts.join(", ") || "none"}</td>
                          <td className="p-2">{product.image.variantIds.length}</td>
                          <td className="p-2">{product.error || (product.changed ? "replaced" : result.dryRun ? "would replace" : "unchanged")}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>
    </AdminLayout>
  );
}
