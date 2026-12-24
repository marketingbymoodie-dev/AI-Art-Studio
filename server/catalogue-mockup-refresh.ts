/**
 * Re-render one colour's catalogue mockups and replace that colour on Shopify.
 * Does not change titles, prices, handles, tags, variants, print files, or Printify.
 */
import { and, asc, eq, isNotNull } from "drizzle-orm";
import {
  colourKey,
  firstProductColour,
  heroFixDecision,
  mediaReplacementIndex,
  mockupRefreshAllowed,
  mockupRefreshShopAllowed,
  productHasColour,
  type MockupRefreshRequest,
} from "@shared/catalogueMockupRefresh";
import { mockupAlt, mockupFileName } from "@shared/flywheelPromote";
import { catalogueShopDomain } from "@shared/operatorCatalogue";
import {
  designCandidates,
  designProducts,
  mockupLibraryColours,
  productTypes,
} from "@shared/schema";
import { blankLibraryTypeId } from "./colour-blanks";
import { db } from "./db";
import {
  blankScenesForLibrary,
  photographPanel,
  readChoice,
  replaceCandidateColourMockup,
  signedLibraryUrl,
  storeCandidateColourMockup,
} from "./mockup-library-store";
import { storage } from "./storage";
import { paceVendor, shopifyThrottled, vendorRetryDelayMs } from "./vendor-backoff";

const SHOPIFY_API = "2025-10";

export type MockupRefreshImage = {
  colour: string;
  currentMediaIds: string[];
  currentAlts: string[];
  variantIds: string[];
  storedPath: string | null;
};

export type MockupRefreshProduct = {
  designProductId: string;
  candidateId: string;
  productTypeId: number;
  shopifyProductId: string;
  title: string;
  handle: string;
  image: MockupRefreshImage;
  firstImageAlt: string;
  firstColour: string;
  isFirstColour: boolean;
  heroAction: "would move" | "skip" | "moved" | "skipped" | "";
  error: string | null;
  changed: boolean;
};

export type MockupRefreshResult = {
  dryRun: boolean;
  mode: MockupRefreshRequest["mode"];
  shop: string;
  blueprintId: number;
  colour: string;
  total: number;
  offset: number;
  limit: number;
  products: MockupRefreshProduct[];
};

async function adminGql(shop: string, token: string, query: string, variables: Record<string, unknown> = {}) {
  for (let attempt = 0; ; attempt++) {
    await paceVendor("shopify");
    const res = await fetch(`https://${shop}/admin/api/${SHOPIFY_API}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json().catch(() => ({}));
    const throttled = shopifyThrottled(json);
    const delay = vendorRetryDelayMs(throttled ? 429 : res.status, res.headers.get("retry-after"), attempt, throttled);
    if (delay != null) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    if (!res.ok || json.errors?.length) {
      const message = (json.errors || []).map((err: { message?: string }) => err.message).filter(Boolean).join("; ");
      throw new Error(message || `Shopify HTTP ${res.status}`);
    }
    return json.data;
  }
}

function productGid(id: string): string {
  return id.startsWith("gid://") ? id : `gid://shopify/Product/${id.replace(/\D/g, "")}`;
}

function variantGid(id: string): string {
  return id.startsWith("gid://") ? id : `gid://shopify/ProductVariant/${id.replace(/\D/g, "")}`;
}

function fileNameFromMediaUrl(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
  } catch {
    return "";
  }
}

function mediaMatchesColour(alt: string, filename: string, title: string, handle: string, colour: string): boolean {
  const expectedAlt = mockupAlt(title, colour).toLowerCase();
  const stem = mockupFileName(handle, colour).replace(/\.jpg$/i, "").toLowerCase();
  return alt.trim().toLowerCase() === expectedAlt || (filename.length > 0 && filename.toLowerCase().startsWith(stem));
}

async function readShopifyColour(shop: string, token: string, shopifyProductId: string, colour: string) {
  const data = await adminGql(shop, token, `query($id: ID!) {
    product(id: $id) {
      title
      handle
      options { name optionValues { name } }
      media(first: 50) {
        nodes { id alt ... on MediaImage { image { url } } }
      }
      variants(first: 100) {
        nodes { id selectedOptions { name value } media(first: 10) { nodes { id } } }
      }
    }
  }`, { id: productGid(shopifyProductId) });
  const product = data?.product;
  if (!product) throw new Error("Shopify returned no product.");
  const title = String(product.title || "");
  const handle = String(product.handle || "");
  const media = (product.media?.nodes || []).map((node: { id?: string; alt?: string | null; image?: { url?: string | null } | null }) => ({
    id: String(node.id || ""),
    alt: String(node.alt || ""),
    filename: fileNameFromMediaUrl(String(node.image?.url || "")),
  })).filter((node: { id: string }) => node.id);
  const matched = media.filter((node: { alt: string; filename: string }) => mediaMatchesColour(node.alt, node.filename, title, handle, colour));
  const colourVariants = (product.variants?.nodes || []).filter((node: { selectedOptions?: Array<{ name?: string; value?: string }> }) => {
    const value = node.selectedOptions?.find((option) => /^colou?r$/i.test(String(option.name || "")))?.value || "";
    return colourKey(value) === colourKey(colour);
  });
  const otherMedia = new Set<string>();
  for (const node of product.variants?.nodes || []) {
    const value = node.selectedOptions?.find((option: { name?: string; value?: string }) => /^colou?r$/i.test(String(option.name || "")))?.value || "";
    if (colourKey(value) === colourKey(colour)) continue;
    for (const media of node.media?.nodes || []) {
      if (media?.id) otherMedia.add(String(media.id));
    }
  }
  const variantMediaIds = colourVariants.flatMap((node: { media?: { nodes?: Array<{ id?: string }> } }) =>
    (node.media?.nodes || []).map((media) => String(media.id || "")).filter((id: string) => id && !otherMedia.has(id)),
  );
  const mediaIds = [...new Set([...matched.map((node: { id: string }) => node.id), ...variantMediaIds])];
  const alts = mediaIds.map((id) => media.find((node: { id: string; alt: string }) => node.id === id)?.alt || "");
  const variants = colourVariants.map((node: { id?: string }) => String(node.id || "")).filter(Boolean);
  const colourOption = (product.options || []).find((option: { name?: string }) => /^colou?r$/i.test(String(option.name || "")));
  const colourOptionValues = (colourOption?.optionValues || []).map((value: { name?: string }) => String(value.name || "")).filter(Boolean);
  const defaultVariantColour = String(
    product.variants?.nodes?.[0]?.selectedOptions?.find((option: { name?: string; value?: string }) => /^colou?r$/i.test(String(option.name || "")))?.value || "",
  );
  const colourMediaId = variantMediaIds[0] || matched[matched.length - 1]?.id || null;
  return {
    title,
    handle,
    media,
    mediaIds,
    alts,
    variantIds: variants,
    colourMediaId,
    firstMediaId: media[0]?.id || "",
    firstImageAlt: media[0]?.alt || media[0]?.filename || "",
    firstColour: firstProductColour(colourOptionValues, defaultVariantColour),
    defaultVariantColour,
    variantColours: (product.variants?.nodes || []).map((node: { selectedOptions?: Array<{ name?: string; value?: string }> }) =>
      String(node.selectedOptions?.find((option) => /^colou?r$/i.test(String(option.name || "")))?.value || ""),
    ),
  };
}

async function moveProductMedia(shop: string, token: string, shopifyProductId: string, mediaId: string, newPosition: number) {
  const moved = await adminGql(shop, token, `mutation($id: ID!, $moves: [MoveInput!]!) {
    productReorderMedia(id: $id, moves: $moves) {
      mediaUserErrors { message }
    }
  }`, {
    id: productGid(shopifyProductId),
    moves: [{ id: mediaId, newPosition: String(newPosition) }],
  });
  const moveErrors = moved?.productReorderMedia?.mediaUserErrors || [];
  if (moveErrors.length) {
    throw new Error(moveErrors.map((err: { message?: string }) => err.message).filter(Boolean).join("; ") || "Shopify did not move the image.");
  }
}

async function replaceShopifyColourImage(args: {
  shop: string;
  token: string;
  shopifyProductId: string;
  title: string;
  handle: string;
  colour: string;
  mockupPath: string;
  oldMediaIds: string[];
  variantIds: string[];
  mediaOrder: string[];
}): Promise<string> {
  const src = await signedLibraryUrl(args.mockupPath);
  const created = await adminGql(args.shop, args.token, `mutation($productId: ID!, $media: [CreateMediaInput!]!) {
    productCreateMedia(productId: $productId, media: $media) {
      media { id }
      mediaUserErrors { message }
    }
  }`, {
    productId: productGid(args.shopifyProductId),
    media: [{
      originalSource: src,
      alt: mockupAlt(args.title, args.colour),
      mediaContentType: "IMAGE",
    }],
  });
  const errors = created?.productCreateMedia?.mediaUserErrors || [];
  if (errors.length) throw new Error(errors.map((err: { message?: string }) => err.message).filter(Boolean).join("; ") || "Shopify did not add the image.");
  const mediaId = String(created?.productCreateMedia?.media?.[0]?.id || "");
  if (!mediaId) throw new Error("Shopify did not return the new image.");
  for (let attempt = 0; attempt < 16; attempt++) {
    const statusData = await adminGql(args.shop, args.token, `query($id: ID!) { node(id: $id) { ... on MediaImage { status } } }`, { id: mediaId });
    const status = String(statusData?.node?.status || "");
    if (status === "READY") break;
    if (status === "FAILED") throw new Error(`Shopify could not process the ${args.colour} mockup.`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  const replaceAt = mediaReplacementIndex(args.mediaOrder, args.oldMediaIds);
  if (replaceAt != null) {
    await moveProductMedia(args.shop, args.token, args.shopifyProductId, mediaId, replaceAt);
  }
  if (args.variantIds.length) {
    for (let i = 0; i < args.variantIds.length; i += 50) {
      const chunk = args.variantIds.slice(i, i + 50);
      const updated = await adminGql(args.shop, args.token, `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) {
          userErrors { message }
        }
      }`, {
        productId: productGid(args.shopifyProductId),
        variants: chunk.map((id) => ({ id: variantGid(id), mediaId })),
      });
      const updateErrors = updated?.productVariantsBulkUpdate?.userErrors || [];
      if (updateErrors.length) throw new Error(updateErrors.map((err: { message?: string }) => err.message).join("; "));
    }
  }
  const stale = args.oldMediaIds.filter((id) => id && id !== mediaId);
  if (stale.length) {
    const deleted = await adminGql(args.shop, args.token, `mutation($productId: ID!, $mediaIds: [ID!]!) {
      productDeleteMedia(productId: $productId, mediaIds: $mediaIds) {
        mediaUserErrors { message }
      }
    }`, { productId: productGid(args.shopifyProductId), mediaIds: stale });
    const deleteErrors = deleted?.productDeleteMedia?.mediaUserErrors || [];
    if (deleteErrors.length) throw new Error(deleteErrors.map((err: { message?: string }) => err.message).join("; "));
  }
  return mediaId;
}

async function colourHexFor(productTypeId: number, colour: string): Promise<string> {
  const libraryId = await blankLibraryTypeId(productTypeId);
  const rows = await db
    .select({ name: mockupLibraryColours.name, hex: mockupLibraryColours.hex })
    .from(mockupLibraryColours)
    .where(eq(mockupLibraryColours.productTypeId, libraryId));
  const hit = rows.find((row) => colourKey(row.name) === colourKey(colour));
  const hex = String(hit?.hex || "").replace(/^#/, "").toUpperCase();
  if (!hex) throw new Error(`${colour} has no stored colour hex.`);
  return hex;
}

type ListedProduct = {
  designProductId: string;
  candidateId: string;
  productTypeId: number | null;
  shopifyProductId: string | null;
  title: string;
  handle: string | null;
  typeName: string;
  blueprintId: number | null;
};

async function listMatchingProducts(shop: string, request: MockupRefreshRequest): Promise<ListedProduct[]> {
  const listed = await db
    .select({
      designProductId: designProducts.id,
      candidateId: designProducts.jobId,
      productTypeId: designProducts.productTypeId,
      shopifyProductId: designProducts.shopifyProductId,
      title: designProducts.title,
      handle: designProducts.handle,
      typeName: productTypes.name,
      blueprintId: productTypes.printifyBlueprintId,
    })
    .from(designProducts)
    .innerJoin(productTypes, eq(designProducts.productTypeId, productTypes.id))
    .where(and(
      eq(designProducts.shop, shop),
      eq(productTypes.printifyBlueprintId, request.blueprintId),
      isNotNull(designProducts.shopifyProductId),
    ))
    .orderBy(asc(designProducts.id));

  const matching: ListedProduct[] = [];
  for (const row of listed) {
    if (!row.productTypeId || !row.shopifyProductId) continue;
    if (request.shopifyProductId && String(row.shopifyProductId).replace(/\D/g, "") !== request.shopifyProductId) continue;
    const choice = await readChoice(row.candidateId);
    const names = [
      ...(choice.mockupImages || []).filter((image) => !image.productTypeId || image.productTypeId === row.productTypeId).map((image) => image.name),
      ...(choice.selectedColors || []).map((color) => color.name),
    ];
    if (!productHasColour(request.colour, names) && names.length) continue;
    matching.push(row);
  }
  return matching;
}

function emptyProduct(row: ListedProduct, colour: string, storedPath: string | null): MockupRefreshProduct {
  return {
    designProductId: row.designProductId,
    candidateId: row.candidateId,
    productTypeId: Number(row.productTypeId),
    shopifyProductId: String(row.shopifyProductId),
    title: row.title,
    handle: String(row.handle || ""),
    image: {
      colour,
      currentMediaIds: [],
      currentAlts: [],
      variantIds: [],
      storedPath,
    },
    firstImageAlt: "",
    firstColour: "",
    isFirstColour: false,
    heroAction: "",
    error: null,
    changed: false,
  };
}

async function requireRefreshShop(shopDomain: string) {
  if (!mockupRefreshAllowed()) throw new Error("Mockup refresh is not available.");
  const shop = catalogueShopDomain(shopDomain);
  if (!shop) throw new Error("Shop is missing.");
  if (!mockupRefreshShopAllowed(shop)) throw new Error("Mockup refresh is available on Petposterous only.");
  const installation = await storage.getShopifyInstallationByShop(shop);
  if (!installation?.accessToken) throw new Error("That shop is not connected.");
  return { shop, token: installation.accessToken };
}

export async function fixCatalogueHeroImages(shopDomain: string, request: MockupRefreshRequest): Promise<MockupRefreshResult> {
  const { shop, token } = await requireRefreshShop(shopDomain);
  const matching = await listMatchingProducts(shop, request);
  const page = matching.slice(request.offset, request.offset + request.limit);
  const products: MockupRefreshProduct[] = [];
  for (const row of page) {
    const item = emptyProduct(row, request.colour, null);
    try {
      const live = await readShopifyColour(shop, token, item.shopifyProductId, request.colour);
      item.title = live.title || item.title;
      item.handle = live.handle || item.handle;
      item.image.currentMediaIds = live.mediaIds;
      item.image.currentAlts = live.alts;
      item.image.variantIds = live.variantIds;
      item.firstImageAlt = live.firstImageAlt;
      item.firstColour = live.firstColour;
      if (!live.variantIds.length) {
        item.error = `${request.colour} is not a variant on this product.`;
        products.push(item);
        continue;
      }
      const decision = heroFixDecision({
        colour: request.colour,
        firstColour: live.firstColour,
        defaultVariantColour: live.defaultVariantColour,
        firstMediaId: live.firstMediaId,
        colourMediaId: live.colourMediaId,
      });
      item.isFirstColour = decision.firstColour;
      if (decision.firstColour && !live.colourMediaId) {
        item.error = `${request.colour} has no mockup image on this product.`;
        item.heroAction = "skip";
        products.push(item);
        continue;
      }
      item.heroAction = decision.action;
      if (request.dryRun || decision.action === "skip") {
        products.push(item);
        continue;
      }
      await moveProductMedia(shop, token, item.shopifyProductId, String(live.colourMediaId), 0);
      item.heroAction = "moved";
      item.changed = true;
    } catch (err) {
      item.error = err instanceof Error ? err.message : String(err);
    }
    products.push(item);
  }
  return {
    dryRun: request.dryRun,
    mode: "fix-hero",
    shop,
    blueprintId: request.blueprintId,
    colour: request.colour,
    total: matching.length,
    offset: request.offset,
    limit: request.limit,
    products,
  };
}

export async function refreshCatalogueMockups(shopDomain: string, request: MockupRefreshRequest): Promise<MockupRefreshResult> {
  if (request.mode === "fix-hero") return fixCatalogueHeroImages(shopDomain, request);
  const { shop, token } = await requireRefreshShop(shopDomain);
  const matching = await listMatchingProducts(shop, request);
  const page = matching.slice(request.offset, request.offset + request.limit);
  const products: MockupRefreshProduct[] = [];
  for (const row of page) {
    const productTypeId = Number(row.productTypeId);
    const shopifyProductId = String(row.shopifyProductId);
    const choice = await readChoice(row.candidateId);
    const stored = (choice.mockupImages || []).find((image) =>
      colourKey(image.name) === colourKey(request.colour)
      && (!image.productTypeId || image.productTypeId === productTypeId),
    );
    const item = emptyProduct(row, request.colour, stored?.path || null);
    try {
      const live = await readShopifyColour(shop, token, shopifyProductId, request.colour);
      item.title = live.title || item.title;
      item.handle = live.handle || item.handle;
      item.image.currentMediaIds = live.mediaIds;
      item.image.currentAlts = live.alts;
      item.image.variantIds = live.variantIds;
      item.firstImageAlt = live.firstImageAlt;
      item.firstColour = live.firstColour;
      item.isFirstColour = heroFixDecision({
        colour: request.colour,
        firstColour: live.firstColour,
        defaultVariantColour: live.defaultVariantColour,
        firstMediaId: live.firstMediaId,
        colourMediaId: live.colourMediaId,
      }).firstColour;
      if (!live.variantIds.length) {
        item.error = `${request.colour} is not a variant on this product.`;
        products.push(item);
        continue;
      }
      if (request.dryRun) {
        products.push(item);
        continue;
      }
      const [candidate] = await db
        .select({ artworkPath: designCandidates.artworkPath, panelId: designCandidates.panelId })
        .from(designCandidates)
        .where(eq(designCandidates.id, row.candidateId))
        .limit(1);
      const artworkPath = String(choice.artworkPath || candidate?.artworkPath || "");
      if (!artworkPath) throw new Error("Candidate artwork is not stored.");
      const libraryId = await blankLibraryTypeId(productTypeId);
      const scenes = await blankScenesForLibrary(libraryId);
      const colourRows = await db
        .select({ name: mockupLibraryColours.name, linkStoredName: mockupLibraryColours.linkStoredName })
        .from(mockupLibraryColours)
        .where(eq(mockupLibraryColours.productTypeId, libraryId));
      const link = colourRows.find((colour) => colourKey(colour.name) === colourKey(request.colour))?.linkStoredName || "";
      const scene = photographPanel(scenes, String(choice.panelId || candidate?.panelId || ""), request.colour, link);
      if (!scene) throw new Error(`${request.colour} has no photograph on this garment.`);
      const hex = await colourHexFor(productTypeId, request.colour);
      const rendered = await storeCandidateColourMockup({
        candidateId: row.candidateId,
        productTypeId,
        typeName: row.typeName,
        panelId: scene.panelId,
        colorName: request.colour,
        colorHex: hex,
        artworkPath,
      });
      await replaceCandidateColourMockup(row.candidateId, { ...rendered, productTypeId });
      await replaceShopifyColourImage({
        shop,
        token,
        shopifyProductId,
        title: item.title,
        handle: item.handle,
        colour: request.colour,
        mockupPath: rendered.path,
        oldMediaIds: live.mediaIds,
        variantIds: live.variantIds,
        mediaOrder: live.media.map((node) => node.id),
      });
      item.image.storedPath = rendered.path;
      item.changed = true;
    } catch (err) {
      item.error = err instanceof Error ? err.message : String(err);
    }
    products.push(item);
  }

  return {
    dryRun: request.dryRun,
    mode: "refresh",
    shop,
    blueprintId: request.blueprintId,
    colour: request.colour,
    total: matching.length,
    offset: request.offset,
    limit: request.limit,
    products,
  };
}
