/**
 * Catalogue variant prices in shop currency (Admin), for the My Pet "+" label.
 * The storefront only has the shopper's presentment price. The shadow is
 * minted from these shop cents plus the surcharge, then Shopify rounds.
 */

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; prices: Record<string, number> }>();

export async function readVariantShopCents(
  shop: string,
  productId: string,
  token: string,
): Promise<Record<string, number>> {
  const id = String(productId || "").replace(/\D/g, "");
  if (!shop || !id || !token) return {};
  const key = `${shop.toLowerCase()}:${id}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.prices;
  const res = await fetch(
    `https://${shop}/admin/api/2025-10/products/${id}/variants.json?limit=250&fields=id,price`,
    {
      headers: { "X-Shopify-Access-Token": token },
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!res.ok) return {};
  const body = (await res.json()) as { variants?: Array<{ id?: number | string; price?: string }> };
  const prices: Record<string, number> = {};
  for (const variant of body.variants || []) {
    const cents = Math.round(parseFloat(String(variant.price)) * 100);
    if (variant.id != null && Number.isFinite(cents) && cents > 0) prices[String(variant.id)] = cents;
  }
  cache.set(key, { at: Date.now(), prices });
  return prices;
}
