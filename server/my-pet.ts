/**
 * My Pet — core orchestration. See shared/myPetSettings.ts for the pure
 * prompt/cap logic and docs/ticket-my-pet-storefront (plan) for the full spec.
 *
 * Flow: upload photo → generate (image edit of the finished design + pet,
 * then composited onto the garment via the same server compositor the
 * catalogue studio uses) → preview → (colour change recomposites, no new
 * generation) → add to cart via the existing resolve-design-variant shadow
 * SKU endpoint (storefront JS calls it directly, same as every other
 * customizer flow) → on purchase, server/my-pet-print-file.ts builds the
 * print file from the stored edited artwork.
 */
import { createHash, randomUUID } from "crypto";
import type { AffiliateReferralHint } from "./creator-affiliate";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { readPublishColorTicks } from "@shared/cataloguePublish";
import { catalogueShopDomain, STAGING_CATALOGUE_SHOP } from "@shared/operatorCatalogue";
import {
  designCandidates,
  designProducts,
  generationEvents,
  generationJobs,
  mockupLibraryColours,
  mockupPanels,
  myPetEmailCaptures,
  myPetGenerationRuns,
  myPetPetPhotos,
  myPetRenders,
  myPetSettings,
  productTypes,
  type MyPetSettingsRow,
} from "@shared/schema";
import {
  MY_PET_DEFAULT_BASE_PROMPT,
  MY_PET_DEFAULT_CAPS,
  MY_PET_DEFAULT_RENDER_PARAMS,
  MY_PET_SUNBURST_ESTIMATED_COST_USD,
  appendMyPetRoutePrompt,
  assembleMyPetPrompt,
  evaluateMyPetCap,
  sanitizeMyPetCaps,
  sanitizeMyPetRenderParams,
  sanitizeMyPetStyleTweaks,
  type MyPetCapResult,
  type MyPetRenderParams,
  type MyPetSettings,
} from "@shared/myPetSettings";
import { MyPetPoseRejectedError, myPetQualityRetryAllowed, myPetShopperRejectionMessage, parsePetMask, type PetMask } from "@shared/myPetQuality";
import {
  MyPetEmailSendError,
  defaultMyPetEmailSender,
  readMyPetEmailSenderPatch,
  resolveMyPetEmailSender,
} from "@shared/myPetEmailSender";
import { db } from "./db";
import { chooseMyPetPanelId, myPetCompositeColours, resolveMyPetCompositeColor, resolveNamedMyPetColour, type MyPetColour, type MyPetColourPalette } from "./my-pet-panel";
import { lookupMyPetPrintifySubmission, type MyPetPrintifyCard } from "./my-pet-printify-retry";
import { CREDENTIALS, REPLICATE_ROUTE_MODELS } from "./generation-providers";
import {
  logMyPetRenderChoice,
  myPetRouteCredential,
  resolveAndCapMyPetRender,
  runMyPetImageEdit as dispatchMyPetImageEdit,
  MyPetRenderRouteError,
} from "./my-pet-render";
import {
  sanitizeMyPetShopRenderRoute,
  sanitizeMyPetStyleRenderRoutes,
  type MyPetResolvedRenderRoute,
} from "@shared/myPetRenderRoute";
import { generationErrorCategory } from "./generation-events";
import { readLibraryObject, renderCandidateOnPanel, signedLibraryUrl, softstyleType, writeLibraryObject } from "./mockup-library-store";
import { decodeDataUrlOrBase64Image, getMyPetObject, listMyPetObjectNames, myPetObjectExists, putMyPetObject, removeMyPetObjects, signedMyPetThumbnail, signedMyPetUrl, signedMyPetUrls } from "./my-pet-storage";
import { checkMyPetEdit, describeShopperPet } from "./my-pet-quality";
import { storage } from "./storage";
import { lookupSourceDesignForListing } from "./my-pet-source-design";
import type { MyPetPromptPart } from "@shared/myPetSettings";

// My Pet uses the shared Replicate account (REPLICATE_API_TOKEN) to call Sunburst
// — openai/gpt-image-2.5-sunburst, the premium tier of the gpt-image-2.5 family
// routed through Replicate. See shared/myPetSettings.ts for the per-call
// parameters (size, quality, background, output_format, output_compression,
// moderation) and MY_PET_SUNBURST_ESTIMATED_COST_USD for the flat cost estimate
// (Replicate's API does not return token usage per prediction).
const MY_PET_REPLICATE_CREDENTIAL = CREDENTIALS["replicate:shared"];
export const MY_PET_REPLICATE_MODEL = REPLICATE_ROUTE_MODELS["replicate-sunburst"];

export async function runMyPetImageEdit(args: {
  prompt: string;
  designUrl: string;
  petUrl: string;
  renderParams: MyPetRenderParams;
  route: MyPetResolvedRenderRoute;
}): Promise<Awaited<ReturnType<typeof dispatchMyPetImageEdit>>> {
  return dispatchMyPetImageEdit(args);
}

const PHOTO_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Storefront preview and picker URLs. Same 30-day window as a cart _mockup_url. */
const STOREFRONT_PREVIEW_TTL_SECONDS = 30 * 24 * 60 * 60;
const EMAIL_PREVIEW_RETENTION_MS = STOREFRONT_PREVIEW_TTL_SECONDS * 1000;

/** Composite on the design's own product type. Staging with no type uses the demo Softstyle row. */
async function composeProductType(shop: string, shopifyProductId: string): Promise<{ id: number; name: string }> {
  const [design] = await db
    .select({ productTypeId: designProducts.productTypeId })
    .from(designProducts)
    .where(and(eq(designProducts.shop, shop), eq(designProducts.shopifyProductId, shopifyProductId)))
    .limit(1);
  const typeId = Number(design?.productTypeId);
  if (Number.isInteger(typeId) && typeId > 0) {
    const [row] = await db
      .select({ id: productTypes.id, name: productTypes.name })
      .from(productTypes)
      .where(eq(productTypes.id, typeId))
      .limit(1);
    if (row) return row;
  }
  if (catalogueShopDomain(shop) === STAGING_CATALOGUE_SHOP) {
    const row = await softstyleType();
    if (row.id > 0) return row;
  }
  throw new Error("This product has no product type, so the pet render cannot choose a garment.");
}

// ─────────────────────────────────────────────────────────────────────────
// Settings
// ─────────────────────────────────────────────────────────────────────────

function rowToSettings(row: MyPetSettingsRow): MyPetSettings {
  // renderParams is JSONB with a defaulted row value — but guard against rows
  // written before the column existed (or an operator setting it to an invalid
  // partial payload by hand) by routing it through the same sanitizer the PUT
  // endpoint uses, falling back to the default per-field.
  const renderParams = sanitizeMyPetRenderParams(row.renderParams, MY_PET_DEFAULT_RENDER_PARAMS);
  return {
    shopDomain: row.shopDomain,
    basePrompt: row.basePrompt || MY_PET_DEFAULT_BASE_PROMPT,
    styleTweaks: (row.styleTweaks as Record<string, string>) || {},
    caps: { perListing: row.capPerListing, perDay: row.capPerDay, emailBonus: row.capEmailBonus },
    renderParams,
    renderRoute: sanitizeMyPetShopRenderRoute({ provider: row.renderProvider, model: row.renderModel }),
    styleRenderRoutes: sanitizeMyPetStyleRenderRoutes(row.styleRenderRoutes),
    surchargeCents: Math.max(0, Math.round(row.surchargeCents || 0)),
    emailFromName: row.myPetEmailFromName || null,
    emailFromAddress: row.myPetEmailFromAddress || null,
    emailReplyTo: row.myPetEmailReplyTo || null,
  };
}

function emailColumnsForShop(shopDomain: string) {
  const fields = defaultMyPetEmailSender(shopDomain);
  return {
    myPetEmailFromName: fields.fromName,
    myPetEmailFromAddress: fields.fromAddress,
    myPetEmailReplyTo: fields.replyTo,
  };
}

export async function getMyPetSettings(shopDomain: string): Promise<MyPetSettings> {
  const [row] = await db.select().from(myPetSettings).where(eq(myPetSettings.shopDomain, shopDomain));
  if (row) return rowToSettings(row);
  const [created] = await db
    .insert(myPetSettings)
    .values({
      shopDomain,
      basePrompt: MY_PET_DEFAULT_BASE_PROMPT,
      styleTweaks: {},
      ...MY_PET_DEFAULT_CAPS_COLUMNS(),
      renderParams: { ...MY_PET_DEFAULT_RENDER_PARAMS },
      renderProvider: "replicate",
      renderModel: "sunburst",
      styleRenderRoutes: {},
      ...emailColumnsForShop(shopDomain),
    })
    .onConflictDoNothing()
    .returning();
  if (created) return rowToSettings(created);
  // Lost the race to insert — another request created it first.
  const [again] = await db.select().from(myPetSettings).where(eq(myPetSettings.shopDomain, shopDomain));
  return again
    ? rowToSettings(again)
    : {
        shopDomain,
        basePrompt: MY_PET_DEFAULT_BASE_PROMPT,
        styleTweaks: {},
        caps: { ...MY_PET_DEFAULT_CAPS },
        renderParams: { ...MY_PET_DEFAULT_RENDER_PARAMS },
        renderRoute: { provider: "replicate", model: "sunburst" },
        styleRenderRoutes: {},
        surchargeCents: 0,
        emailFromName: defaultMyPetEmailSender(shopDomain).fromName,
        emailFromAddress: defaultMyPetEmailSender(shopDomain).fromAddress,
        emailReplyTo: defaultMyPetEmailSender(shopDomain).replyTo,
      };
}

function MY_PET_DEFAULT_CAPS_COLUMNS() {
  return {
    capPerListing: MY_PET_DEFAULT_CAPS.perListing,
    capPerDay: MY_PET_DEFAULT_CAPS.perDay,
    capEmailBonus: MY_PET_DEFAULT_CAPS.emailBonus,
  };
}

export async function updateMyPetSettings(
  shopDomain: string,
  patch: {
    basePrompt?: string;
    styleTweaks?: unknown;
    caps?: unknown;
    renderParams?: unknown;
    renderRoute?: unknown;
    styleRenderRoutes?: unknown;
    surchargeCents?: unknown;
    emailFromName?: unknown;
    emailFromAddress?: unknown;
    emailReplyTo?: unknown;
  },
): Promise<MyPetSettings> {
  const current = await getMyPetSettings(shopDomain);
  const basePrompt = typeof patch.basePrompt === "string" && patch.basePrompt.trim() ? patch.basePrompt.trim().slice(0, 4000) : current.basePrompt;
  const styleTweaks = patch.styleTweaks !== undefined ? sanitizeMyPetStyleTweaks(patch.styleTweaks) : current.styleTweaks;
  const caps = patch.caps !== undefined ? sanitizeMyPetCaps(patch.caps, current.caps) : current.caps;
  const renderParams =
    patch.renderParams !== undefined ? sanitizeMyPetRenderParams(patch.renderParams, current.renderParams) : current.renderParams;
  const renderRoute = patch.renderRoute !== undefined
    ? sanitizeMyPetShopRenderRoute(patch.renderRoute, current.renderRoute)
    : current.renderRoute;
  const styleRenderRoutes = patch.styleRenderRoutes !== undefined
    ? sanitizeMyPetStyleRenderRoutes(patch.styleRenderRoutes)
    : current.styleRenderRoutes;
  const surchargeRaw = patch.surchargeCents !== undefined ? Math.round(Number(patch.surchargeCents)) : current.surchargeCents;
  const surchargeCents = Number.isFinite(surchargeRaw) ? Math.min(100_000, Math.max(0, surchargeRaw)) : current.surchargeCents;
  const emailSender = readMyPetEmailSenderPatch(patch, {
    fromName: current.emailFromName,
    fromAddress: current.emailFromAddress,
    replyTo: current.emailReplyTo,
  });
  await db
    .insert(myPetSettings)
    .values({
      shopDomain,
      basePrompt,
      styleTweaks,
      capPerListing: caps.perListing,
      capPerDay: caps.perDay,
      capEmailBonus: caps.emailBonus,
      renderParams,
      renderProvider: renderRoute.provider,
      renderModel: renderRoute.model,
      styleRenderRoutes,
      surchargeCents,
      myPetEmailFromName: emailSender.fromName,
      myPetEmailFromAddress: emailSender.fromAddress,
      myPetEmailReplyTo: emailSender.replyTo,
    })
    .onConflictDoUpdate({
      target: myPetSettings.shopDomain,
      set: {
        basePrompt,
        styleTweaks,
        capPerListing: caps.perListing,
        capPerDay: caps.perDay,
        capEmailBonus: caps.emailBonus,
        renderParams,
        renderProvider: renderRoute.provider,
        renderModel: renderRoute.model,
        styleRenderRoutes,
        surchargeCents,
        myPetEmailFromName: emailSender.fromName,
        myPetEmailFromAddress: emailSender.fromAddress,
        myPetEmailReplyTo: emailSender.replyTo,
        updatedAt: new Date(),
      },
    });
  return {
    shopDomain,
    basePrompt,
    styleTweaks,
    caps,
    renderParams,
    renderRoute,
    styleRenderRoutes,
    surchargeCents,
    emailFromName: emailSender.fromName,
    emailFromAddress: emailSender.fromAddress,
    emailReplyTo: emailSender.replyTo,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Candidate lookup / eligibility
// ─────────────────────────────────────────────────────────────────────────

export type MyPetEligibleCandidate = {
  id: string;
  shopDomain: string;
  species: string;
  artStyle: string;
  punchline: string;
  artworkPath: string;
  poseNote: string;
  keepElements: string;
  myPetDesignNotes: string;
  inkOnly: boolean;
  productFamily: string;
  myPetRenderProvider: string | null;
  myPetRenderModel: string | null;
  petMask: PetMask | null;
  panelId: string;
  selectedColors: Array<{ name: string; hex: string }>;
  publishColorTicks: Record<string, string[]>;
};

export class MyPetCandidateIneligibleError extends Error {}

/** The product type has no scene we can composite onto. Returned as HTTP 200. */
export class MyPetBlankMissingError extends Error {
  constructor(message = "This shirt doesn't have a mockup for that colour yet. Please try another colour.") {
    super(message);
    this.name = "MyPetBlankMissingError";
  }
}

export const MY_PET_BLANK_MISSING_MESSAGE =
  "This shirt doesn't have a mockup for that colour yet. Please try another colour.";

/**
 * The candidate's panel belongs to one product type. Use it only when this
 * type has that scene; otherwise use this type's own default scene.
 */
export async function panelIdForProductType(productTypeId: number, candidatePanelId: string): Promise<string> {
  const rows = await db
    .select({
      panelId: mockupPanels.panelId,
      isDefault: mockupPanels.isDefault,
      kind: mockupPanels.kind,
    })
    .from(mockupPanels)
    .where(and(eq(mockupPanels.productTypeId, productTypeId), eq(mockupPanels.view, "front")));
  const panelId = chooseMyPetPanelId(candidatePanelId, rows);
  if (!panelId) throw new MyPetBlankMissingError();
  if (panelId !== candidatePanelId) {
    console.log(`[my-pet] panel for type ${productTypeId} candidate=${candidatePanelId} using=${panelId}`);
  }
  return panelId;
}

export async function getEligibleCandidateForMyPet(shop: string, candidateId: string): Promise<MyPetEligibleCandidate> {
  const [row] = await db.select().from(designCandidates).where(eq(designCandidates.id, candidateId));
  if (!row) throw new MyPetCandidateIneligibleError("Design not found");
  if (row.shopDomain !== shop) throw new MyPetCandidateIneligibleError("Design not found");
  if (row.status !== "promoted") throw new MyPetCandidateIneligibleError("Design is not published");
  if (!row.artworkPath) throw new MyPetCandidateIneligibleError("Design has no stored artwork");
  if (!row.panelId) throw new MyPetCandidateIneligibleError("Design has no scene set");
  const colors = Array.isArray(row.selectedColors) ? (row.selectedColors as Array<{ name: string; hex: string }>) : [];
  if (!colors.length) throw new MyPetCandidateIneligibleError("Design has no colours set");
  return {
    id: row.id,
    shopDomain: row.shopDomain,
    species: row.species,
    artStyle: row.artStyle,
    punchline: row.punchline || "",
    artworkPath: row.artworkPath,
    poseNote: row.poseNote || "",
    keepElements: row.keepElements || "",
    myPetDesignNotes: row.myPetDesignNotes || "",
    inkOnly: row.inkOnly === true,
    productFamily: row.productFamily || "apparel",
    myPetRenderProvider: row.myPetRenderProvider || null,
    myPetRenderModel: row.myPetRenderModel || null,
    petMask: parsePetMask(row.petMask),
    panelId: row.panelId,
    selectedColors: colors,
    publishColorTicks: readPublishColorTicks(row.publishColorTicks),
  };
}

function preferProducedSceneColours(rows: Array<{ name: string; hex: string; kind: string }>): MyPetColour[] {
  const byName = new Map<string, { name: string; hex: string; kind: string }>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    if (!key) continue;
    const prev = byName.get(key);
    if (!prev || (prev.kind !== "produced" && row.kind === "produced")) byName.set(key, row);
  }
  return [...byName.values()].map((row) => ({ name: row.name, hex: row.hex }));
}

async function myPetColourPalette(productTypeId: number, panelId: string, candidate: MyPetEligibleCandidate): Promise<MyPetColourPalette> {
  const { blankLibraryTypeId } = await import("./colour-blanks");
  const libraryId = await blankLibraryTypeId(productTypeId);
  const [sceneRows, libraryRows] = await Promise.all([
    db
      .select({
        name: mockupPanels.garmentColor,
        hex: mockupPanels.garmentHex,
        kind: mockupPanels.kind,
      })
      .from(mockupPanels)
      .where(and(eq(mockupPanels.productTypeId, productTypeId), eq(mockupPanels.view, "front"), eq(mockupPanels.panelId, panelId)))
      .orderBy(desc(mockupPanels.createdAt)),
    db
      .select({
        name: mockupLibraryColours.name,
        hex: mockupLibraryColours.hex,
        linkStoredName: mockupLibraryColours.linkStoredName,
      })
      .from(mockupLibraryColours)
      .where(and(eq(mockupLibraryColours.productTypeId, libraryId), eq(mockupLibraryColours.active, true))),
  ]);
  return {
    publishTicks: candidate.publishColorTicks[String(productTypeId)] || [],
    sceneColours: preferProducedSceneColours(sceneRows),
    libraryColours: libraryRows,
    selectedColors: candidate.selectedColors,
  };
}

function rememberColourUrl(map: Record<string, string>, requestedName: string | null | undefined, colour: MyPetColour, url: string) {
  map[colour.name] = url;
  const requested = String(requestedName || "").trim();
  if (requested) map[requested] = url;
  const alias = String(colour.linkStoredName || "").trim();
  if (alias) map[alias] = url;
}

// ─────────────────────────────────────────────────────────────────────────
// Caps — cookie device key AND client IP, whichever is stricter (plan: "no
// login, cookie + IP").
// ─────────────────────────────────────────────────────────────────────────

async function countRenders(
  shop: string,
  shopifyProductId: string | null,
  deviceKey: string,
  clientIp: string,
  sinceDailyOnly: boolean,
): Promise<{ perListingCount: number; dailyCount: number; perListingRenderIds: string[] }> {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [deviceDaily] = await db
    .select({ n: sql<number>`count(*)` })
    .from(myPetRenders)
    .where(and(eq(myPetRenders.shopDomain, shop), eq(myPetRenders.deviceKey, deviceKey), gte(myPetRenders.createdAt, dayAgo)));
  const [ipDaily] = clientIp
    ? await db
        .select({ n: sql<number>`count(*)` })
        .from(myPetRenders)
        .where(and(eq(myPetRenders.shopDomain, shop), eq(myPetRenders.clientIp, clientIp), gte(myPetRenders.createdAt, dayAgo)))
    : [{ n: 0 }];
  let perListingCount = 0;
  // Bug 3 diagnostic: the actual device-scoped render ids counted against this
  // product, so a merchant/debugger can reconcile "what's in the DB right now"
  // against what the shopper remembers doing, without a manual DB dump.
  let perListingRenderIds: string[] = [];
  if (!sinceDailyOnly && shopifyProductId) {
    const deviceListingRows = await db
      .select({ id: myPetRenders.id })
      .from(myPetRenders)
      .where(and(eq(myPetRenders.shopDomain, shop), eq(myPetRenders.deviceKey, deviceKey), eq(myPetRenders.shopifyProductId, shopifyProductId)));
    const [ipListing] = clientIp
      ? await db
          .select({ n: sql<number>`count(*)` })
          .from(myPetRenders)
          .where(and(eq(myPetRenders.shopDomain, shop), eq(myPetRenders.clientIp, clientIp), eq(myPetRenders.shopifyProductId, shopifyProductId)))
      : [{ n: 0 }];
    perListingCount = Math.max(deviceListingRows.length, Number(ipListing?.n) || 0);
    perListingRenderIds = deviceListingRows.map((r) => r.id);
  }
  return { perListingCount, dailyCount: Math.max(Number(deviceDaily?.n) || 0, Number(ipDaily?.n) || 0), perListingRenderIds };
}

async function hasEmailBonus(shop: string, deviceKey: string, shopifyProductId: string): Promise<boolean> {
  // Polish F (Model 2): the +2 bonus is granted only to shoppers who explicitly
  // opted in to the Petposterous Press (marketing_consent=true), not for every
  // email submission. The "Just save my design" secondary button still records
  // a capture row (marketing_consent=false, enabling the save-link email) but
  // does NOT earn the bonus — keeping the "Sign up for 2 more custom designs"
  // copy honest. No backfill needed: all existing captures already carry a
  // concrete true/false consent from the pre-change checkbox state.
  const [row] = await db
    .select({ id: myPetEmailCaptures.id })
    .from(myPetEmailCaptures)
    .where(and(
      eq(myPetEmailCaptures.shopDomain, shop),
      eq(myPetEmailCaptures.deviceKey, deviceKey),
      eq(myPetEmailCaptures.shopifyProductId, shopifyProductId),
      eq(myPetEmailCaptures.marketingConsent, true),
    ))
    .limit(1);
  return !!row;
}

export type MyPetCapStatus = MyPetCapResult & {
  perListingCount: number;
  perListingLimit: number;
  perListingRemaining: number;
  /** Base per-listing limit before any email bonus — lets the client show "X of Y (incl. Z email bonus)". */
  perListingBaseLimit: number;
  /** Configured email-bonus amount (settings.caps.emailBonus), regardless of whether it's been applied yet. */
  emailBonusAmount: number;
  dailyCount: number;
  dailyLimit: number;
  dailyRemaining: number;
  /** True when this shopper has email-saved on this product, so emailBonus is already in perListingLimit. */
  emailBonusApplied: boolean;
  /** True when the shopper can earn +emailBonus more attempts by saving their email on this product. */
  emailBonusAvailable: boolean;
  /** First 8 chars of the signed device key — same prefix the Railway cap-check log line shows. */
  deviceKeyShort: string;
  /** Bug 3 diagnostic: the exact render ids counted against this product for this device. */
  diagnostics: { shopifyProductId: string; countedRenderIds: string[] };
};

export async function checkMyPetCap(args: {
  shop: string;
  shopifyProductId: string;
  deviceKey: string;
  clientIp: string;
}): Promise<MyPetCapStatus> {
  const settings = await getMyPetSettings(args.shop);
  const [{ perListingCount, dailyCount, perListingRenderIds }, emailBonus] = await Promise.all([
    countRenders(args.shop, args.shopifyProductId, args.deviceKey, args.clientIp, false),
    hasEmailBonus(args.shop, args.deviceKey, args.shopifyProductId),
  ]);
  const base = evaluateMyPetCap({ perListingCount, dailyCount, hasEmailBonus: emailBonus, caps: settings.caps });
  const perListingLimit = settings.caps.perListing + (emailBonus ? settings.caps.emailBonus : 0);
  const dailyLimit = settings.caps.perDay;
  const status: MyPetCapStatus = {
    ...base,
    perListingCount,
    perListingLimit,
    perListingRemaining: Math.max(0, perListingLimit - perListingCount),
    perListingBaseLimit: settings.caps.perListing,
    emailBonusAmount: settings.caps.emailBonus,
    dailyCount,
    dailyLimit,
    dailyRemaining: Math.max(0, dailyLimit - dailyCount),
    emailBonusApplied: emailBonus,
    emailBonusAvailable: !emailBonus && settings.caps.emailBonus > 0,
    deviceKeyShort: args.deviceKey.slice(0, 8),
    diagnostics: { shopifyProductId: args.shopifyProductId, countedRenderIds: perListingRenderIds },
  };
  console.log(
    `[my-pet] cap check shop=${args.shop} product=${args.shopifyProductId} ` +
      `device=${args.deviceKey.slice(0, 8)} ip=${args.clientIp || "-"} ` +
      `perListing=${perListingCount}/${perListingLimit} daily=${dailyCount}/${dailyLimit} ` +
      `emailBonus=${emailBonus ? "applied" : "none"} allowed=${base.allowed} ` +
      `renderIds=[${perListingRenderIds.map((id) => id.slice(0, 8)).join(",")}]` +
      (base.allowed ? "" : ` reason=${base.reason}`),
  );
  return status;
}

// ─────────────────────────────────────────────────────────────────────────
// Photo upload
// ─────────────────────────────────────────────────────────────────────────

export async function uploadMyPetPhoto(shop: string, deviceKey: string, imageData: string): Promise<{ photoId: string }> {
  const buf = decodeDataUrlOrBase64Image(imageData);
  if (buf.length > 15 * 1024 * 1024) throw new Error("Photo is too large");
  const photoId = randomUUID();
  const path = `pet-photos/${shop}/${photoId}.png`;
  await putMyPetObject(path, buf, "image/png");
  await db.insert(myPetPetPhotos).values({ id: photoId, shopDomain: shop, deviceKey, storagePath: path });
  return { photoId };
}

// ─────────────────────────────────────────────────────────────────────────
// Generate (image edit + compositor preview)
// ─────────────────────────────────────────────────────────────────────────

export type MyPetGenerateResult = {
  renderId: string;
  jobId: string;
  previewUrl: string;
  colorName: string;
  /**
   * BUG D (post-staging-89) — server-side pre-composite: at generate time
   * we composite the shopper's chosen colour synchronously (previewUrl) AND
   * every other candidate colour in parallel, returning the full
   * {colourName: signedUrl} map so the client can pre-populate its
   * per-colour cache. Every subsequent swatch click is then a CLIENT CACHE
   * HIT (instant <img src=…> swap, no /recomposite round-trip, no Supabase
   * sign, no server compose). Trades ~3-8s of parallel compose on top of
   * the existing ~22s generate wait for permanently-instant colour swaps.
   * Shopper eats the cost once per design; the current per-swap 6s was
   * being paid every single click.
   *
   * Partial failures silently drop the failed colour from the map (compose
   * is deterministic and retried on demand via /recomposite on first click,
   * which still has its own server-side cache lookup as a fallback).
   */
  previewUrlsByColor: Record<string, string>;
  /** Every ticked colour for this shirt. The chosen one is in the map immediately. The rest fill in behind it. */
  colourNames: string[];
};

async function persistMyPetRunPrompt(args: {
  runId: string;
  shop: string;
  shopifyProductId: string;
  candidateId: string;
  prompt: string;
  parts: MyPetPromptPart[];
  model: string;
  quality: string;
}): Promise<void> {
  try {
    const source = await lookupSourceDesignForListing(args.shop, args.shopifyProductId);
    await db.update(myPetGenerationRuns).set({
      candidateId: args.candidateId,
      finalPrompt: args.prompt,
      promptBreakdown: args.parts,
      renderModel: args.model,
      renderQuality: args.quality,
      sourceDesignHandle: source?.handle || null,
      sourceDesignProductId: source?.shopifyProductId || args.shopifyProductId,
    }).where(and(eq(myPetGenerationRuns.id, args.runId), eq(myPetGenerationRuns.shopDomain, args.shop)));
  } catch (err) {
    console.warn(`[my-pet] could not store prompt log for ${args.runId.slice(0, 8)}:`, (err as Error)?.message);
  }
}

export async function generateMyPetRender(args: {
  shop: string;
  shopifyProductId: string;
  candidate: MyPetEligibleCandidate;
  photoId: string;
  deviceKey: string;
  clientIp: string;
  colorName: string | null;
  sizeId: string | null;
  /** Referring creator, read by the storefront from its own cookie. */
  affiliate?: AffiliateReferralHint | null;
  /** Generation-run id. Used only to persist the prompt log. */
  runId?: string;
}): Promise<MyPetGenerateResult> {
  const [photo] = await db.select().from(myPetPetPhotos).where(eq(myPetPetPhotos.id, args.photoId));
  if (!photo || photo.shopDomain !== args.shop || photo.deviceKey !== args.deviceKey) {
    throw new Error("Pet photo not found — please upload again");
  }
  const settings = await getMyPetSettings(args.shop);
  const resolvedRender = resolveAndCapMyPetRender({
    shopDomain: args.shop,
    listingProvider: args.candidate.myPetRenderProvider,
    listingModel: args.candidate.myPetRenderModel,
    artStyle: args.candidate.artStyle,
    productFamily: args.candidate.productFamily,
    shopRoute: settings.renderRoute,
    styleRoutes: settings.styleRenderRoutes,
    renderParams: settings.renderParams,
  });
  logMyPetRenderChoice({
    shop: args.shop,
    candidateId: args.candidate.id,
    route: resolvedRender.route,
    quality: resolvedRender.renderParams.quality,
  });
  let petDescription = "";
  let visionCostUsd = 0;
  let visionMs = 0;
  let originalArt: Buffer | null = null;
  try {
    const [photoBuf, artworkBuf] = await Promise.all([
      getMyPetObject(photo.storagePath),
      readLibraryObject(args.candidate.artworkPath),
    ]);
    originalArt = artworkBuf;
    const described = await describeShopperPet(photoBuf);
    petDescription = described.description;
    visionCostUsd += described.costUsd;
    visionMs += described.durationMs;
  } catch (err) {
    console.warn(`[my-pet] pet description skipped: ${(err as Error)?.message}`);
  }
  const sourceDesign = await lookupSourceDesignForListing(args.shop, args.shopifyProductId);
  const assembled = assembleMyPetPrompt(settings, {
    species: args.candidate.species,
    artStyle: args.candidate.artStyle,
    punchline: args.candidate.punchline,
  }, {
    petDescription,
    poseNote: args.candidate.poseNote,
    keepElements: args.candidate.keepElements,
    designNotes: args.candidate.myPetDesignNotes,
    sourceDesignHandle: sourceDesign?.handle,
    inkOnly: args.candidate.inkOnly === true,
  });
  const prompt = appendMyPetRoutePrompt(assembled.prompt, resolvedRender.route);
  const promptParts = prompt === assembled.prompt
    ? assembled.parts
    : [
        ...assembled.parts,
        {
          order: assembled.parts.length + 1,
          key: "ideogram-transparency",
          label: "Ideogram transparency",
          source: "App wrapper · Ideogram route",
          text: prompt.slice(assembled.prompt.length).trim(),
        },
      ];
  if (args.runId) {
    await persistMyPetRunPrompt({
      runId: args.runId,
      shop: args.shop,
      shopifyProductId: args.shopifyProductId,
      candidateId: args.candidate.id,
      prompt,
      parts: promptParts,
      model: resolvedRender.route.modelSlug,
      quality: resolvedRender.renderParams.quality,
    });
  }
  // Issue 5 (post-staging-93) — prompt diagnostic. getMyPetSettings has no
  // in-memory cache (fresh DB SELECT every call via rowToSettings), so a
  // save from /admin/my-pet-settings is live on the very next generate.
  // When the Sunburst output doesn't reflect a merchant edit to basePrompt,
  // this log settles the debate between (a) stale cache / wrong shop /
  // wrong row and (b) the wording isn't strong enough to steer the model:
  //
  //   basePromptSource        — "default" if no row override, else "db"
  //   basePromptLen / tweakLen — quick sanity-check sizes
  //   basePromptHead           — first 160 chars of the stored basePrompt
  //                               so Craig can eyeball-match what he saved
  //   fullPromptLen            — bytes shipped to Replicate
  //   fullPromptHead/Tail      — first 240 + last 240 chars of the exact
  //                               string sent to Replicate (base + tweak +
  //                               details + locked rules concatenated)
  //
  // Log at info level — intentionally chatty, scoped to generate calls so
  // it runs at most once per cap-attempt. Trimmed to ~720 chars total so
  // Railway doesn't truncate it mid-prompt.
  const tweak = settings.styleTweaks?.[args.candidate.artStyle] || "";
  const basePromptSource = settings.basePrompt && settings.basePrompt !== MY_PET_DEFAULT_BASE_PROMPT ? "db" : "default";
  console.log(
    `[my-pet] prompt diagnostic shop=${args.shop} ` +
      `candidate=${args.candidate.id?.slice(0, 8) || "?"} ` +
      `artStyle=${args.candidate.artStyle || "?"} ` +
      `basePromptSource=${basePromptSource} basePromptLen=${settings.basePrompt.length} ` +
      `tweakLen=${tweak.length} designNotesLen=${(args.candidate.myPetDesignNotes || "").length} fullPromptLen=${prompt.length}`,
  );
  console.log(`[my-pet] prompt basePromptHead=${JSON.stringify(settings.basePrompt.slice(0, 160))}`);
  console.log(`[my-pet] prompt fullPromptHead=${JSON.stringify(prompt.slice(0, 240))}`);
  console.log(`[my-pet] prompt fullPromptTail=${JSON.stringify(prompt.slice(-240))}`);
  const designNotesLine = (args.candidate.myPetDesignNotes || "").trim();
  console.log(
    `[my-pet] prompt designNotes=${JSON.stringify(designNotesLine ? `Design-specific instructions: ${designNotesLine}` : "")}`,
  );

  // Signed HTTPS URLs for both references — keeps Replicate's POST body small
  // vs. inlining multi-MB base64 data URLs, and matches the catalogue flow.
  // Both buckets are the same ones the compositor reads from.
  const [designUrl, petUrl] = await Promise.all([
    signedLibraryUrl(args.candidate.artworkPath),
    signedMyPetUrl(photo.storagePath),
  ]);
  const started = Date.now();
  const renderParams: MyPetRenderParams = resolvedRender.renderParams;
  const renderRoute = resolvedRender.route;

  let result;
  try {
    result = await runMyPetImageEdit({ prompt, designUrl, petUrl, renderParams, route: renderRoute });
  } catch (err) {
    await recordMyPetGenerationEvent({
      shop: args.shop,
      success: false,
      durationMs: Date.now() - started,
      error: err,
      route: renderRoute,
      quality: renderParams.quality,
      productFamily: args.candidate.productFamily,
    });
    throw err;
  }

  const renderId = randomUUID();
  const editedPath = `my-pet/edited/${renderId}.png`;
  let sunburstCalls = 1;
  let editMs = result.durationMs;
  let editedBuf = Buffer.from(result.data, "base64");
  // The pet box is stored for the operator nudge. Pasting it back onto the
  // original doubled the animal in the staging test, because the edit is not
  // in the same pixels as the artwork. The shopper gets the edit itself.
  if (originalArt) {
    const logCheck = (qa: Awaited<ReturnType<typeof checkMyPetEdit>>) => {
      console.log(`[my-pet] quality check ${JSON.stringify({
        pass: qa.pass,
        checked: qa.checked,
        rejection: qa.rejection,
        visibleFrontPaws: qa.visibleFrontPaws,
        visibleHindPaws: qa.visibleHindPaws,
        noteFrontPaws: qa.noteFrontPaws,
        noteHindPaws: qa.noteHindPaws,
        reason: qa.reason,
      })}`);
      if (qa.rejection) console.log(`[my-pet] ${qa.rejection}`);
    };
    let qa: Awaited<ReturnType<typeof checkMyPetEdit>> | null = null;
    try {
      qa = await checkMyPetEdit(originalArt, editedBuf, args.candidate.poseNote || "", args.candidate.keepElements || "");
      visionCostUsd += qa.costUsd;
      visionMs += qa.durationMs;
      logCheck(qa);
    } catch (err) {
      console.warn(`[my-pet] quality check skipped: ${(err as Error)?.message}`);
    }
    if (qa && myPetQualityRetryAllowed(qa.checked && !qa.pass, false)) {
      const retryPrompt = `${prompt} The previous attempt failed this check: ${qa.reason}. Correct only that.`;
      if (args.runId) {
        await persistMyPetRunPrompt({
          runId: args.runId,
          shop: args.shop,
          shopifyProductId: args.shopifyProductId,
          candidateId: args.candidate.id,
          prompt: retryPrompt,
          parts: [
            ...assembled.parts,
            {
              order: assembled.parts.length + 1,
              key: "quality-retry",
              label: "Quality retry suffix",
              source: "App wrapper · quality check",
              text: `The previous attempt failed this check: ${qa.reason}. Correct only that.`,
            },
          ],
          model: renderRoute.modelSlug,
          quality: renderParams.quality,
        });
      }
      const retry = await runMyPetImageEdit({
        prompt: retryPrompt,
        designUrl,
        petUrl,
        renderParams,
        route: renderRoute,
      });
      sunburstCalls = 2;
      editMs += retry.durationMs;
      result = retry;
      editedBuf = Buffer.from(retry.data, "base64");
      console.log("[my-pet] quality retry used.");
      try {
        qa = await checkMyPetEdit(originalArt, editedBuf, args.candidate.poseNote || "", args.candidate.keepElements || "");
        visionCostUsd += qa.costUsd;
        visionMs += qa.durationMs;
        logCheck(qa);
      } catch (err) {
        console.warn(`[my-pet] quality recheck skipped: ${(err as Error)?.message}`);
        qa = null;
      }
      if (qa && qa.checked && !qa.pass) {
        console.log("[my-pet] quality retry failed. The shopper is not shown this image and it is not saved.");
        await recordMyPetGenerationEvent({
          shop: args.shop,
          success: false,
          durationMs: editMs + visionMs,
          estimatedCostUsd: sunburstCalls * MY_PET_SUNBURST_ESTIMATED_COST_USD + visionCostUsd,
          model: renderRoute.modelSlug,
          quality: renderParams.quality,
          providerRequestId: result.providerRequestId,
          route: renderRoute,
          productFamily: args.candidate.productFamily,
          error: qa.reason,
        });
        throw new MyPetPoseRejectedError(myPetShopperRejectionMessage({
          petDescription,
          elementsPass: qa.elementsPass,
          extraPaw: qa.extraPaw,
          positionMiss: qa.positionMiss,
        }));
      }
    }
  }
  await writeLibraryObject(editedPath, editedBuf, "image/png");

  // STAGING-102 — Craig reports every non-chosen colour composite shows the
  // ORIGINAL design (tabby cat for Your Delivery Arrived) instead of the
  // Sunburst output. Only the chosen colour is right. These logs identify
  // whether the Sunburst bytes ever reach the compositor, whether every
  // call reads the same path, and whether the output bytes differ between
  // colours or are identical (which would prove the compose is reading a
  // stale/wrong input).
  const editedHashFull = createHash("md5").update(editedBuf).digest("hex");
  const editedHash = editedHashFull.slice(0, 16);
  const editedPathTail = editedPath.split("/").pop() || editedPath;
  console.log(
    `[my-pet] pre-compose source editedPath=${editedPathTail} ` +
      `editedBufLen=${editedBuf.length} editedMd5=${editedHash}`,
  );
  // Defensive read-back — if Supabase hands us back bytes that don't match
  // what we just uploaded, every per-colour compose that reads this path
  // via getObject() will overlay the wrong artwork. One storage round-trip
  // per generate (~100-300ms) is a worthwhile sanity check while we chase
  // STAGING-102; we can strip once it's confirmed not the cause.
  try {
    const readBack = await readLibraryObject(editedPath);
    const readBackHash = createHash("md5").update(readBack).digest("hex").slice(0, 16);
    if (readBackHash !== editedHash) {
      console.error(
        `[my-pet] pre-compose CRITICAL editedPath read-back MISMATCH ` +
          `wrote=${editedHash} read=${readBackHash} path=${editedPathTail} ` +
          `wroteLen=${editedBuf.length} readLen=${readBack.length}`,
      );
    } else {
      console.log(`[my-pet] pre-compose read-back OK md5=${readBackHash}`);
    }
  } catch (err) {
    console.warn(
      `[my-pet] pre-compose read-back failed path=${editedPathTail}: ${(err as Error)?.message}`,
    );
  }

  const productType = await composeProductType(args.shop, args.shopifyProductId);
  const panelId = await panelIdForProductType(productType.id, args.candidate.panelId);
  const palette = await myPetColourPalette(productType.id, panelId, args.candidate);
  const color = resolveMyPetCompositeColor({ ...palette, requestedName: args.colorName });
  if (!color) throw new MyPetBlankMissingError();
  // STAGING-104 — reverted staging-103's forceRecolour workaround after an
  // offline trace proved the produced path on real staging data (render
  // 25a79e80 / candidate 07a0d57a) composites the Sunburst output correctly
  // onto the real per-colour panel photo for every colour, both WITH and
  // WITHOUT forceRecolour. The visual "original design on wrong colour"
  // symptom Craig reported was not a compose bug — it's the catalogue-side
  // mockupImages (approveCandidateChoice composites original artwork onto
  // each colour, flywheel-promote uploads them to Shopify as the variant
  // images) leaking through the client-side hero-swap race when the swatch
  // changes. Reverting here restores the photorealistic produced-path
  // output (real per-colour tee photo + shading) instead of the flatter
  // recoloured-white output. See the hero-guard fallback warn added in
  // appai-my-pet.js for the matching instrumentation on the client race.
  console.log(
    `[my-pet] pre-compose chosen start colour=${color.name} ` +
      `designSrc=${editedPathTail} panelId=${panelId} ` +
      `composeFn=renderCandidateOnPanel forceRecolour=false ` +
      `steps=[loadPerColourBlank, overlayDesign, flatten]`,
  );
  const { png: previewPng, source: chosenMode } = await renderCandidateOnPanel({
    productTypeId: productType.id,
    typeName: productType.name,
    panelId,
    colorName: color.name,
    colorHex: color.hex,
    artworkPath: editedPath,
  });
  const chosenHash = createHash("md5").update(previewPng).digest("hex").slice(0, 16);
  console.log(
    `[my-pet] pre-compose chosen done colour=${color.name} ` +
      `mode=${chosenMode} outputLen=${previewPng.length} outputMd5=${chosenHash}`,
  );
  // Canonical preview path — stays `{renderId}.png` for backward-compat with
  // every existing row (myPetRenders.previewPath, the sweep's object delete,
  // email save, etc.). The per-colour sibling we additionally write below
  // feeds the recomposite cache.
  const previewPath = `my-pet/previews/${renderId}.png`;
  await putMyPetObject(previewPath, previewPng, "image/png");
  const previewUrl = await signedMyPetUrl(previewPath, STOREFRONT_PREVIEW_TTL_SECONDS);

  // Deterministic per-colour path matches recompositeMyPetRender's naming
  // scheme so a later `/recomposite` for the chosen (or any pre-composited)
  // colour finds the file and hits its CACHE HIT fast path. STAGING-96 bug:
  // the cross-session restore paths (resolve-render, resolve-token) now
  // read these same deterministic paths to rebuild previewUrlsByColor on
  // return visits — see collectExistingPreviewUrlsByColor below. If this
  // slug function ever changes shape, update it there too or the restore
  // paths will stop seeing pre-composited colours and shoppers go back to
  // the 4s-per-click /recomposite tax they had on staging-95 and earlier.
  const previewPathFor = (name: string) => myPetPreviewPathForColor(renderId, name);
  const chosenPerColorPath = previewPathFor(color.name);
  try {
    await putMyPetObject(chosenPerColorPath, previewPng, "image/png");
  } catch (err) {
    console.warn("[my-pet] chosen-colour sibling write failed:", (err as Error)?.message);
  }

  // BUG D — pre-composite every OTHER candidate colour in parallel so the
  // client can seed state.previewUrlByColor with all N urls and every swatch
  // click is a client-cache hit. Promise.allSettled + per-colour try/catch
  // means one bad colour (missing mockup panel, etc.) never blocks the
  // chosen one from returning. Each entry we succeed in composing goes
  // straight into the server-side cache too, so a cross-session restore
  // path still hits CACHE HIT on recomposite.
  const colourList = myPetCompositeColours({ ...palette, requestedName: args.colorName });
  const otherColors = colourList.filter(
    (c) => c.name.trim().toLowerCase() !== color.name.trim().toLowerCase(),
  );
  const previewUrlsByColor: Record<string, string> = {};
  rememberColourUrl(previewUrlsByColor, args.colorName, color, previewUrl);
  const colourNames = colourList.map((entry) => entry.name);
  queueColourPreviews({
    renderId,
    productTypeId: productType.id,
    typeName: productType.name,
    panelId,
    editedPath,
    editedPathTail,
    editedHash,
    chosenHash,
    colors: otherColors,
  });

  // Replicate's API does not return per-prediction token usage, so we record
  // a flat measured cost (see MY_PET_SUNBURST_ESTIMATED_COST_USD). Update that
  // constant if size/quality in MY_PET_DEFAULT_RENDER_PARAMS change.
  const estimatedCostUsd = sunburstCalls * MY_PET_SUNBURST_ESTIMATED_COST_USD + visionCostUsd;
  await recordMyPetGenerationEvent({
    shop: args.shop,
    success: true,
    durationMs: editMs + visionMs,
    estimatedCostUsd,
    model: renderRoute.modelSlug,
    quality: renderParams.quality,
    providerRequestId: result.providerRequestId,
    route: renderRoute,
    productFamily: args.candidate.productFamily,
  });

  const jobId = randomUUID();
  await db.insert(generationJobs).values({
    id: jobId,
    shop: args.shop,
    // Lets /api/storefront/resolve-design-variant's ownership check (anon
    // session must match job.sessionId — see decideJobAccess) pass: our own
    // device cookie doubles as that anon session id, forwarded again at
    // resolve-variant time in routes/my-pet.ts.
    sessionId: args.deviceKey,
    status: "complete",
    prompt,
    size: args.sizeId || null,
    frameColor: color.name,
    productTypeId: String(productType.id),
    designImageUrl: previewUrl,
    designState: {
      source: "my-pet",
      candidateId: args.candidate.id,
      renderId,
      petPhotoId: args.photoId,
      artStyle: args.candidate.artStyle,
      species: args.candidate.species,
      punchline: args.candidate.punchline,
      editedArtworkPath: editedPath,
      colorName: color.name,
      colorHex: color.hex,
      sizeId: args.sizeId || null,
      panelId,
    },
    expiresAt: new Date(Date.now() + EMAIL_PREVIEW_RETENTION_MS),
  });

  await db.insert(myPetRenders).values({
    id: renderId,
    shopDomain: args.shop,
    deviceKey: args.deviceKey,
    clientIp: args.clientIp || null,
    shopifyProductId: args.shopifyProductId,
    candidateId: args.candidate.id,
    petPhotoId: args.photoId,
    previewPath,
    jobId,
    colorId: color.name,
    sizeId: args.sizeId || null,
    durationMs: editMs + visionMs,
    estimatedCostUsd: estimatedCostUsd != null ? String(estimatedCostUsd) : null,
    replicatePredictionId: result.providerRequestId,
    replicatePredictionUrl: result.providerRequestUrl,
  });

  if (args.affiliate?.username) {
    const hint = args.affiliate;
    try {
      const { recordAffiliateReferralEvent } = await import("./creator-affiliate-events");
      await recordAffiliateReferralEvent({
        shop: args.shop,
        username: hint.username,
        kind: "generation",
        channel: hint.channel,
        refAtSec: hint.refAtSec,
        generationJobId: jobId,
        productTypeId: productType.id,
      });
    } catch (err) {
      console.warn("[my-pet] referral generation not recorded:", (err as Error)?.message);
    }
  }

  // STAGING-95 bug — the pre-composite map `previewUrlsByColor` is built
  // ~150 lines above (and the `[my-pet] generate pre-compose ... ok=N`
  // log confirms the compositions succeed server-side), but this final
  // return literal was missing the field entirely. The HTTP handler in
  // routes/my-pet.ts just spreads `...result` back to the client, so when
  // the field is absent here the client receives no map and
  // state.previewUrlByColor stays `{}`. Every subsequent swatch click
  // then triggered a lazy /recomposite round-trip (~4s each) instead of
  // the designed <1ms client cache hit. TypeScript didn't catch the
  // regression because tsconfig doesn't currently flag missing non-
  // optional properties on object literals returned from an async
  // function declared with an explicit Promise<...> return type.
  console.log(
    `[my-pet] generate response renderId=${renderId.slice(0, 8)} ` +
      `chosenColor=${color.name} includedColours=[${Object.keys(previewUrlsByColor).join(",")}] ` +
      `mapSize=${Object.keys(previewUrlsByColor).length}`,
  );
  return { renderId, jobId, previewUrl, colorName: color.name, previewUrlsByColor, colourNames };
}

async function recordMyPetGenerationEvent(args: {
  shop: string;
  success: boolean;
  durationMs: number;
  estimatedCostUsd?: number | null;
  model?: string;
  quality?: string;
  providerRequestId?: string | null;
  error?: unknown;
  route?: MyPetResolvedRenderRoute;
  productFamily?: string | null;
}): Promise<void> {
  try {
    const cred = args.route ? myPetRouteCredential(args.route) : {
      provider: "replicate",
      scope: MY_PET_REPLICATE_CREDENTIAL.scope,
      ref: MY_PET_REPLICATE_CREDENTIAL.id,
    };
    await db.insert(generationEvents).values({
      kind: "image",
      route: "my-pet-generate",
      shopDomain: args.shop,
      productFamily: args.productFamily || "apparel",
      provider: cred.provider,
      credentialScope: cred.scope,
      credentialRef: cred.ref,
      model: args.model ?? args.route?.modelSlug ?? MY_PET_REPLICATE_MODEL,
      quality: args.quality ?? MY_PET_DEFAULT_RENDER_PARAMS.quality,
      durationMs: Math.round(args.durationMs),
      // Replicate's API does not return per-prediction token usage.
      usage: null,
      estimatedCostUsd: args.estimatedCostUsd != null ? args.estimatedCostUsd.toFixed(6) : null,
      providerRequestId: args.providerRequestId ?? null,
      providerMime: "image/png",
      success: args.success,
      errorCategory: args.success ? null : generationErrorCategory(args.error),
      endUserHash: null,
    });
  } catch (err) {
    console.warn("[my-pet] failed to write generation event:", (err as Error)?.message);
  }
}

// A phone lock drops the browser request. The run keeps going, and the
// client polls it. Eight minutes covers a vision retry plus a stalled worker.
const MY_PET_RUN_TTL_MS = 8 * 60 * 1000;

export type MyPetGenerationView =
  | { pending: true; jobId: string }
  | { pending: false; ok: true; jobId: string; result: MyPetGenerateResult }
  | { pending: false; ok: false; jobId: string; code: string; message: string };

function isMyPetRunId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function failureFromGenerateError(err: unknown): { code: string; message: string } {
  if (err instanceof MyPetPoseRejectedError) return { code: "pose_rejected", message: err.message };
  if (err instanceof MyPetCandidateIneligibleError) return { code: "candidate_ineligible", message: err.message };
  if (err instanceof MyPetRenderRouteError) return { code: "render_route", message: err.message };
  const msg = String((err as Error)?.message || err);
  if (err instanceof MyPetBlankMissingError || /has no produced colourway|has no white master/i.test(msg)) {
    return {
      code: "blank_missing",
      message: err instanceof MyPetBlankMissingError ? err.message : MY_PET_BLANK_MISSING_MESSAGE,
    };
  }
  if (
    msg.startsWith("Pet photo not found") ||
    msg.startsWith("Photo is too large") ||
    msg === "Original edit is missing — please generate again"
  ) {
    return { code: "photo_not_found", message: msg };
  }
  console.error("[my-pet] generate failed:", msg);
  return { code: "server_error", message: "We couldn't create this design right now. Please try again." };
}

function viewFromRun(row: typeof myPetGenerationRuns.$inferSelect): MyPetGenerationView {
  if (row.status === "complete" && row.result && typeof row.result === "object") {
    return { pending: false, ok: true, jobId: row.id, result: row.result as unknown as MyPetGenerateResult };
  }
  if (row.status === "failed") {
    return {
      pending: false,
      ok: false,
      jobId: row.id,
      code: row.errorCode || "failed",
      message: row.errorMessage || "We couldn't create this design right now. Please try again.",
    };
  }
  return { pending: true, jobId: row.id };
}

async function loadGenerationRun(id: string) {
  const [row] = await db.select().from(myPetGenerationRuns).where(eq(myPetGenerationRuns.id, id)).limit(1);
  return row || null;
}

async function completeGenerationRun(runId: string, args: {
  shop: string;
  shopifyProductId: string;
  candidate: MyPetEligibleCandidate;
  photoId: string;
  deviceKey: string;
  clientIp: string;
  colorName: string | null;
  sizeId: string | null;
  affiliate?: AffiliateReferralHint | null;
}): Promise<void> {
  try {
    const result = await generateMyPetRender({ ...args, runId });
    await db.update(myPetGenerationRuns).set({
      status: "complete",
      result,
      finishedAt: new Date(),
    }).where(and(eq(myPetGenerationRuns.id, runId), eq(myPetGenerationRuns.status, "running")));
    console.log(`[my-pet] generation run complete id=${runId.slice(0, 8)}`);
  } catch (err) {
    const failure = failureFromGenerateError(err);
    try {
      await db.update(myPetGenerationRuns).set({
        status: "failed",
        errorCode: failure.code,
        errorMessage: failure.message,
        finishedAt: new Date(),
      }).where(and(eq(myPetGenerationRuns.id, runId), eq(myPetGenerationRuns.status, "running")));
    } catch (updateErr) {
      console.warn("[my-pet] could not store generation failure:", (updateErr as Error)?.message);
    }
  }
}

export async function startMyPetGeneration(args: {
  runId: string;
  shop: string;
  shopifyProductId: string;
  candidateId: string;
  photoId: string;
  deviceKey: string;
  clientIp: string;
  colorName: string | null;
  sizeId: string | null;
  affiliate?: AffiliateReferralHint | null;
}): Promise<MyPetGenerationView> {
  const runId = isMyPetRunId(args.runId) ? args.runId : randomUUID();
  const existing = await loadGenerationRun(runId);
  if (existing) {
    if (existing.shopDomain !== args.shop || existing.deviceKey !== args.deviceKey) {
      return { pending: false, ok: false, jobId: runId, code: "not_found", message: "We couldn't find that design. Please try again." };
    }
    return viewFromRun(existing);
  }

  const freshAfter = new Date(Date.now() - MY_PET_RUN_TTL_MS);
  const [inflight] = await db.select().from(myPetGenerationRuns).where(and(
    eq(myPetGenerationRuns.shopDomain, args.shop),
    eq(myPetGenerationRuns.deviceKey, args.deviceKey),
    eq(myPetGenerationRuns.shopifyProductId, args.shopifyProductId),
    eq(myPetGenerationRuns.status, "running"),
    gte(myPetGenerationRuns.createdAt, freshAfter),
  )).orderBy(asc(myPetGenerationRuns.createdAt)).limit(1);
  if (inflight) return { pending: true, jobId: inflight.id };

  const candidate = await getEligibleCandidateForMyPet(args.shop, args.candidateId);
  const cap = await checkMyPetCap({
    shop: args.shop,
    shopifyProductId: args.shopifyProductId,
    deviceKey: args.deviceKey,
    clientIp: args.clientIp,
  });
  if (!cap.allowed) {
    return { pending: false, ok: false, jobId: runId, code: cap.reason, message: cap.message };
  }

  try {
    await db.insert(myPetGenerationRuns).values({
      id: runId,
      shopDomain: args.shop,
      deviceKey: args.deviceKey,
      shopifyProductId: args.shopifyProductId,
      photoId: args.photoId,
      status: "running",
    });
  } catch {
    const raced = await loadGenerationRun(runId);
    if (raced && raced.shopDomain === args.shop && raced.deviceKey === args.deviceKey) return viewFromRun(raced);
    throw new Error("Could not start the design");
  }

  const running = await db.select().from(myPetGenerationRuns).where(and(
    eq(myPetGenerationRuns.shopDomain, args.shop),
    eq(myPetGenerationRuns.deviceKey, args.deviceKey),
    eq(myPetGenerationRuns.shopifyProductId, args.shopifyProductId),
    eq(myPetGenerationRuns.status, "running"),
    gte(myPetGenerationRuns.createdAt, freshAfter),
  )).orderBy(asc(myPetGenerationRuns.createdAt), asc(myPetGenerationRuns.id));
  const winner = running[0];
  if (winner && winner.id !== runId) {
    await db.update(myPetGenerationRuns).set({
      status: "failed",
      errorCode: "superseded",
      errorMessage: "A design is already being created.",
      finishedAt: new Date(),
    }).where(and(eq(myPetGenerationRuns.id, runId), eq(myPetGenerationRuns.status, "running")));
    return { pending: true, jobId: winner.id };
  }

  console.log(`[my-pet] generation run started id=${runId.slice(0, 8)}`);
  try {
    const settings = await getMyPetSettings(args.shop);
    const resolvedRender = resolveAndCapMyPetRender({
      shopDomain: args.shop,
      listingProvider: candidate.myPetRenderProvider,
      listingModel: candidate.myPetRenderModel,
      artStyle: candidate.artStyle,
      productFamily: candidate.productFamily,
      shopRoute: settings.renderRoute,
      styleRoutes: settings.styleRenderRoutes,
      renderParams: settings.renderParams,
    });
    const sourceDesign = await lookupSourceDesignForListing(args.shop, args.shopifyProductId);
    const wouldSend = assembleMyPetPrompt(settings, {
      species: candidate.species,
      artStyle: candidate.artStyle,
      punchline: candidate.punchline,
    }, {
      poseNote: candidate.poseNote,
      keepElements: candidate.keepElements,
      designNotes: candidate.myPetDesignNotes,
      sourceDesignHandle: sourceDesign?.handle,
      inkOnly: candidate.inkOnly === true,
    });
    await persistMyPetRunPrompt({
      runId,
      shop: args.shop,
      shopifyProductId: args.shopifyProductId,
      candidateId: candidate.id,
      prompt: wouldSend.prompt,
      parts: wouldSend.parts,
      model: resolvedRender.route.modelSlug,
      quality: resolvedRender.renderParams.quality,
    });
  } catch (err) {
    console.warn(`[my-pet] could not store would-send prompt for ${runId.slice(0, 8)}:`, (err as Error)?.message);
  }
  void completeGenerationRun(runId, {
    shop: args.shop,
    shopifyProductId: args.shopifyProductId,
    candidate,
    photoId: args.photoId,
    deviceKey: args.deviceKey,
    clientIp: args.clientIp,
    colorName: args.colorName,
    sizeId: args.sizeId,
    affiliate: args.affiliate,
  });
  return { pending: true, jobId: runId };
}

export async function getMyPetGenerationStatus(shop: string, deviceKey: string, jobId: string): Promise<MyPetGenerationView | null> {
  if (!isMyPetRunId(jobId)) return null;
  const row = await loadGenerationRun(jobId);
  if (!row || row.shopDomain !== shop || row.deviceKey !== deviceKey) return null;
  if (row.status === "running" && row.createdAt.getTime() < Date.now() - MY_PET_RUN_TTL_MS) {
    const message = "Something interrupted the design. Tap to try again.";
    await db.update(myPetGenerationRuns).set({
      status: "failed",
      errorCode: "interrupted",
      errorMessage: message,
      finishedAt: new Date(),
    }).where(and(eq(myPetGenerationRuns.id, jobId), eq(myPetGenerationRuns.status, "running")));
    return { pending: false, ok: false, jobId, code: "interrupted", message };
  }
  return viewFromRun(row);
}

// ─────────────────────────────────────────────────────────────────────────
// Recomposite on colour change — no model call
// ─────────────────────────────────────────────────────────────────────────

async function rememberRenderSelection(renderId: string, colorName: string | null, sizeName: string | null): Promise<void> {
  const patch: { colorId?: string; sizeId?: string } = {};
  const colour = String(colorName || "").trim();
  const size = String(sizeName || "").trim();
  if (colour) patch.colorId = colour;
  if (size) patch.sizeId = size;
  if (!patch.colorId && !patch.sizeId) return;
  await db.update(myPetRenders).set(patch).where(eq(myPetRenders.id, renderId));
}

/** Persist the colour and size the shopper picked after generate. */
export async function updateMyPetSelection(args: {
  shop: string;
  deviceKey: string;
  renderId: string;
  colorName?: string | null;
  sizeName?: string | null;
}): Promise<{ colorName: string | null; sizeName: string | null }> {
  const [render] = await db.select().from(myPetRenders).where(eq(myPetRenders.id, args.renderId));
  if (!render || render.shopDomain !== args.shop || render.deviceKey !== args.deviceKey) {
    throw new Error("Design not found");
  }
  await rememberRenderSelection(render.id, args.colorName ?? null, args.sizeName ?? null);
  return {
    colorName: String(args.colorName || "").trim() || render.colorId,
    sizeName: String(args.sizeName || "").trim() || render.sizeId,
  };
}

export async function recompositeMyPetRender(args: { shop: string; deviceKey: string; renderId: string; colorName: string }): Promise<{ previewUrl: string; colorName: string; previewUrlsByColor: Record<string, string> }> {
  // UX 5: timing breakdown so a slow colour-swap smoke test tells us whether
  // the lag is compose, storage write, signing, or job update — not a guess.
  const started = Date.now();
  const [render] = await db.select().from(myPetRenders).where(eq(myPetRenders.id, args.renderId));
  if (!render || render.shopDomain !== args.shop || render.deviceKey !== args.deviceKey) {
    throw new Error("Design not found");
  }
  const candidate = await getEligibleCandidateForMyPet(args.shop, render.candidateId);
  const productType = await composeProductType(args.shop, render.shopifyProductId);
  const panelId = await panelIdForProductType(productType.id, candidate.panelId);
  const palette = await myPetColourPalette(productType.id, panelId, candidate);
  const color = resolveMyPetCompositeColor({ ...palette, requestedName: args.colorName });
  if (!color) throw new MyPetBlankMissingError();
  const job = render.jobId ? await storage.getGenerationJob(render.jobId) : undefined;
  const designState = (job?.designState as Record<string, unknown>) || {};
  const editedArtworkPath = String(designState.editedArtworkPath || "");
  if (!editedArtworkPath) throw new Error("Original edit is missing — please generate again");
  const afterLookup = Date.now();

  const previewPath = `my-pet/previews/${render.id}-${color.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`;

  // Bug A (post-staging-86): the composite for a given (renderId, colour) is
  // deterministic (same artwork + same mockup + same colour hex = identical
  // bytes), so a repeat colour swap in the modal was paying ~4-5s of pointless
  // compose+write every time. If the object already exists in storage, skip
  // the compose and just re-sign — cuts repeat swaps from the user-reported
  // 6s down to a Supabase metadata-list + createSignedUrl round-trip.
  const cacheHit = await myPetObjectExists(previewPath);
  if (cacheHit) {
    const previewUrl = await signedMyPetUrl(previewPath, STOREFRONT_PREVIEW_TTL_SECONDS);
    const afterSign = Date.now();
    if (render.jobId) {
      await storage.updateGenerationJob(render.jobId, {
        designImageUrl: previewUrl,
        frameColor: color.name,
        designState: { ...designState, colorName: color.name, colorHex: color.hex },
      } as any);
    }
    const afterJobUpdate = Date.now();
    const collectedColours = await collectExistingPreviewUrlsByColor({
      shop: args.shop,
      renderId: render.id,
      candidateId: render.candidateId,
      shopifyProductId: render.shopifyProductId,
      chosenColorName: color.name,
      chosenPreviewPath: previewPath,
    });
    const previewUrlsByColor = collectedColours.urls;
    console.log(
      `[my-pet] recomposite CACHE HIT renderId=${render.id.slice(0, 8)} color=${color.name} ` +
        `lookup=${afterLookup - started}ms sign=${afterSign - afterLookup}ms ` +
        `jobUpdate=${afterJobUpdate - afterSign}ms total=${afterJobUpdate - started}ms ` +
        `mapSize=${Object.keys(previewUrlsByColor).length}`,
    );
    // A colour file is not a saved choice. Warming one design's other
    // colours, or another design's thumbnail, must not overwrite colorId.
    // The shopper's swatch saves through updateMyPetSelection.
    rememberColourUrl(previewUrlsByColor, args.colorName, color, previewUrl);
    return { previewUrl, colorName: color.name, previewUrlsByColor };
  }

  // STAGING-104 — matches generate's revert of forceRecolour. Produced path
  // gives photorealistic per-colour panel photo output; the same code path
  // generate uses, so recomposite stays identity-equal (modulo signed URL
  // timestamp) with the pre-composited sibling if there was one.
  const { png } = await renderCandidateOnPanel({
    productTypeId: productType.id,
    typeName: productType.name,
    panelId,
    colorName: color.name,
    colorHex: color.hex,
    artworkPath: editedArtworkPath,
  });
  const afterCompose = Date.now();
  await putMyPetObject(previewPath, png, "image/png");
  const previewUrl = await signedMyPetUrl(previewPath, STOREFRONT_PREVIEW_TTL_SECONDS);
  const afterStorage = Date.now();

  if (render.jobId) {
    await storage.updateGenerationJob(render.jobId, {
      designImageUrl: previewUrl,
      frameColor: color.name,
      designState: { ...designState, colorName: color.name, colorHex: color.hex },
    } as any);
  }
  const afterJobUpdate = Date.now();

  const collectedColours = await collectExistingPreviewUrlsByColor({
    shop: args.shop,
    renderId: render.id,
    candidateId: render.candidateId,
    shopifyProductId: render.shopifyProductId,
    chosenColorName: color.name,
    chosenPreviewPath: previewPath,
  });
  const previewUrlsByColor = collectedColours.urls;
  console.log(
    `[my-pet] recomposite FRESH renderId=${render.id.slice(0, 8)} color=${color.name} ` +
      `lookup=${afterLookup - started}ms compose=${afterCompose - afterLookup}ms ` +
      `storage=${afterStorage - afterCompose}ms jobUpdate=${afterJobUpdate - afterStorage}ms ` +
      `total=${afterJobUpdate - started}ms ` +
      `mapSize=${Object.keys(previewUrlsByColor).length}`,
  );
  rememberColourUrl(previewUrlsByColor, args.colorName, color, previewUrl);

  return { previewUrl, colorName: color.name, previewUrlsByColor };
}

// ─────────────────────────────────────────────────────────────────────────
// Add to cart — the storefront calls the existing /api/storefront/resolve-
// design-variant endpoint itself (same one every other customizer flow uses
// for its shadow SKU), so this only has to hand back a job id and a FRESH
// signed preview URL (the one on the job row may have expired by now).
// ─────────────────────────────────────────────────────────────────────────

/** Shadow reuse key: job + catalog variant + this render's colour and size. */
export function myPetShadowDesignId(
  jobId: string,
  variantId: string,
  renderId: string,
  colorName: string,
  sizeName: string,
): string {
  const slug = (raw: string) =>
    String(raw || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "x";
  const vid = String(variantId || "").replace(/\D/g, "");
  return `${jobId}::${vid}::${renderId}-${slug(colorName)}-${slug(sizeName)}`;
}

function myPetUrlTail(url: string): string {
  return String(url || "").split("?")[0].split("#")[0].split("/").pop() || "";
}

export async function getMyPetRenderForAddToCart(args: {
  shop: string;
  deviceKey: string;
  renderId: string;
  colorName?: string | null;
  sizeName?: string | null;
  variantId?: string | null;
  /** Gallery URL the shopper is already showing. Skips the storage exists check. */
  knownPreviewUrl?: string | null;
}): Promise<{
  jobId: string;
  previewUrl: string;
  renderId: string;
  colorName: string;
  designId: string;
  /** Human-readable line-item label (e.g. "My Pet — Vintage Engraving"). */
  designLabel: string;
}> {
  const [render] = await db.select().from(myPetRenders).where(eq(myPetRenders.id, args.renderId));
  if (!render || render.shopDomain !== args.shop || render.deviceKey !== args.deviceKey || !render.jobId) {
    throw new Error("Design not found");
  }
  const colorName = String(args.colorName || "").trim();
  const sizeName = String(args.sizeName || "").trim();
  const knownPreview = String(args.knownPreviewUrl || "");
  let previewPath = render.previewPath;
  let previewUrl = knownPreview.startsWith("https://") ? knownPreview : "";
  if (!previewUrl && colorName) {
    const colourPath = myPetPreviewPathForColor(render.id, colorName);
    const exists = await myPetObjectExists(colourPath).catch(() => false);
    if (exists) {
      previewPath = colourPath;
    } else {
      try {
        const composed = await recompositeMyPetRender({
          shop: args.shop,
          deviceKey: args.deviceKey,
          renderId: render.id,
          colorName,
        });
        if (composed.previewUrl) {
          previewUrl = composed.previewUrl;
          previewPath = myPetPreviewPathForColor(render.id, composed.colorName || colorName);
          console.log(
            `[my-pet] atc recomposite colour=${composed.colorName || colorName} mockupTail=${myPetUrlTail(previewUrl)}`,
          );
        }
      } catch (err) {
        console.warn(
          `[my-pet] atc colour file missing and recomposite failed colour=${colorName}:`,
          (err as Error)?.message || err,
        );
      }
    }
  }
  if (!previewUrl) previewUrl = await signedMyPetUrl(previewPath, STOREFRONT_PREVIEW_TTL_SECONDS);
  console.log(
    `[my-pet] atc colour=${colorName || "generation"} size=${sizeName || "?"} ` +
      `mockupTail=${myPetUrlTail(previewUrl)} path=${previewPath}`,
  );
  // Enrich the label with the candidate's art style for cart readability.
  // Fallback to a plain "My Pet" if the candidate was later unpromoted.
  let designLabel = "My Pet";
  try {
    const [candidate] = await db
      .select({ artStyle: designCandidates.artStyle })
      .from(designCandidates)
      .where(eq(designCandidates.id, render.candidateId));
    if (candidate?.artStyle) {
      // "vintage-engraving" → "Vintage Engraving"
      const pretty = String(candidate.artStyle)
        .split(/[-_]/)
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
        .join(" ");
      designLabel = `My Pet — ${pretty}`;
    }
  } catch { /* label is cosmetic — never block ATC on it */ }
  return {
    jobId: render.jobId,
    previewUrl,
    renderId: render.id,
    colorName,
    designId: myPetShadowDesignId(
      render.jobId,
      String(args.variantId || ""),
      render.id,
      colorName,
      sizeName,
    ),
    designLabel,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// UX 6 — resolve a render by id for same-device cross-session restore.
// Client keeps { renderId, jobId, candidateId } in localStorage (never the
// signed previewUrl — that expires in an hour); on return visit it calls this
// to get a freshly-signed URL, or a clean "not_found" if the render was swept
// or belongs to a different device_key (e.g. localStorage survived but the
// signed device key cookie/localStorage was cleared and re-minted).
// ─────────────────────────────────────────────────────────────────────────

/**
 * Shared slug function used by generate's pre-composite write AND the
 * restore-path read below. MUST stay identical shape so the paths match.
 * Keep in sync with the inline previewPathFor in generateMyPetRender.
 */
export function myPetPreviewPathForColor(renderId: string, colorName: string): string {
  const slug = colorName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `my-pet/previews/${renderId}-${slug}.png`;
}

const colourPreviewWarm = new Set<string>();

/** Compose the other ticked colours after the chosen one is already on screen. No extra image-model call. */
function queueColourPreviews(args: {
  renderId: string;
  productTypeId: number;
  typeName: string;
  panelId: string;
  editedPath: string;
  editedPathTail: string;
  editedHash: string;
  chosenHash: string;
  colors: MyPetColour[];
}): void {
  if (!args.colors.length || colourPreviewWarm.has(args.renderId)) return;
  colourPreviewWarm.add(args.renderId);
  const started = Date.now();
  void Promise.allSettled(args.colors.map(async (other) => {
    const otherPath = myPetPreviewPathForColor(args.renderId, other.name);
    const otherPathTail = otherPath.split("/").pop() || otherPath;
    const existing = await myPetObjectExists(otherPath);
    if (!existing) {
      const { png, source } = await renderCandidateOnPanel({
        productTypeId: args.productTypeId,
        typeName: args.typeName,
        panelId: args.panelId,
        colorName: other.name,
        colorHex: other.hex,
        artworkPath: args.editedPath,
      });
      const outHash = createHash("md5").update(png).digest("hex").slice(0, 16);
      console.log(
        `[my-pet] background colour=${other.name} mode=${source} outputMd5=${outHash} ` +
          `matchesChosen=${outHash === args.chosenHash} outputSrc=${otherPathTail}`,
      );
      await putMyPetObject(otherPath, png, "image/png");
    }
  })).then((results) => {
    const failed = results.filter((row) => row.status === "rejected").length;
    for (const row of results) {
      if (row.status === "rejected") console.warn("[my-pet] background colour failed:", (row.reason as Error)?.message || row.reason);
    }
    console.log(
      `[my-pet] background colours ready renderId=${args.renderId.slice(0, 8)} ` +
        `others=${args.colors.length} ok=${args.colors.length - failed} failed=${failed} ` +
        `durationMs=${Date.now() - started}`,
    );
  }).finally(() => {
    colourPreviewWarm.delete(args.renderId);
  });
}

/**
 * STAGING-96 restore-path bug — generate returns the full
 * previewUrlsByColor map so the client seeds state.previewUrlByColor and
 * every swatch click is a <1ms CLIENT CACHE HIT. But both restore paths
 * (resolve-render reading from localStorage on hard refresh,
 * resolve-token following an emailed save link) were only returning the
 * single chosen-colour previewUrl — client's map stayed empty and every
 * swatch click cost a 4s /recomposite round-trip.
 *
 * Fix: this helper rebuilds the map from storage on restore. The per-
 * colour PNGs still exist (generate's pre-composite wrote them at
 * deterministic paths and nothing sweeps them until 30d retention),
 * so we probe each candidate colour with myPetObjectExists and sign
 * the ones that land. Signed with EMAIL_PREVIEW_RETENTION_MS so the
 * URLs stay valid for the full 30d restore window.
 *
 * Colours the candidate was unpromoted for (or that failed their
 * pre-composite at generate time, since that path is Promise.allSettled)
 * are silently omitted — the client's existing /recomposite lazy path
 * still works as the fallback for them. Failing candidate lookup
 * entirely (candidate row deleted, shopDomain mismatch) returns an
 * empty map rather than throwing — the restore itself must still
 * succeed with the main previewUrl even if the colour map can't be
 * rebuilt.
 */
async function collectExistingPreviewUrlsByColor(args: {
  shop: string;
  renderId: string;
  candidateId: string;
  shopifyProductId: string | null;
  chosenColorName: string | null;
  chosenPreviewPath: string;
}): Promise<{ urls: Record<string, string>; colourNames: string[] }> {
  const map: Record<string, string> = {};
  const colourNames: string[] = [];
  if (args.chosenColorName) colourNames.push(args.chosenColorName);
  // The row's colour is the one the shopper saved. A later swatch change
  // updates colorId and writes a slugged file; the original previewPath
  // stays the generate-time shirt. Prefer the slugged file so the name
  // and the pixels are the same colour.
  if (args.chosenColorName) {
    try {
      const slugged = myPetPreviewPathForColor(args.renderId, args.chosenColorName);
      const sluggedExists = await myPetObjectExists(slugged).catch(() => false);
      map[args.chosenColorName] = await signedMyPetUrl(
        sluggedExists ? slugged : args.chosenPreviewPath,
        STOREFRONT_PREVIEW_TTL_SECONDS,
      );
    } catch (err) {
      console.warn(`[my-pet] restore: chosen-colour sign failed for render ${args.renderId.slice(0, 8)}:`, (err as Error)?.message);
    }
  }
  // One folder listing names every colour file this render already has.
  // The storefront only asks for a recomposite of a colour that is not in
  // this map, so every existing file must be in it — not only the publish
  // ticks. Before this, a tee with ten colours and two ticks cost seven
  // recomposite POSTs on every design open.
  try {
    const existingNames = new Set(await listMyPetObjectNames("my-pet/previews", `${args.renderId}-`));
    const [candidate] = await db.select().from(designCandidates).where(eq(designCandidates.id, args.candidateId));
    if (!candidate || candidate.shopDomain !== args.shop) return { urls: map, colourNames };
    const storedColors = Array.isArray(candidate.selectedColors)
      ? (candidate.selectedColors as Array<{ name: string; hex: string }>)
      : [];
    let names = storedColors.map((color) => color.name);
    // Every colour this type can render, so a file written for a colour
    // outside the ticks (a swatch the shopper tried) is listed too.
    const renderable: string[] = [];
    if (args.shopifyProductId && candidate.panelId) {
      try {
        const eligible = await getEligibleCandidateForMyPet(args.shop, candidate.id);
        const productType = await composeProductType(args.shop, args.shopifyProductId);
        const panelId = await panelIdForProductType(productType.id, eligible.panelId);
        const palette = await myPetColourPalette(productType.id, panelId, eligible);
        const composable = myPetCompositeColours({ ...palette, requestedName: args.chosenColorName });
        for (const colour of [...palette.sceneColours, ...palette.libraryColours, ...palette.selectedColors]) {
          const resolved = resolveNamedMyPetColour(colour.name, palette);
          if (resolved?.name) renderable.push(resolved.name);
        }
        if (composable.length) {
          names = composable.map((color) => color.name);
          const missing = composable.filter((color) => !existingNames.has(myPetPreviewPathForColor(args.renderId, color.name).split("/").pop() || ""));
          queueColourPreviews({
            renderId: args.renderId,
            productTypeId: productType.id,
            typeName: productType.name,
            panelId,
            editedPath: `my-pet/edited/${args.renderId}.png`,
            editedPathTail: `${args.renderId}.png`,
            editedHash: "",
            chosenHash: "",
            colors: missing,
          });
        }
      } catch (err) {
        console.warn(`[my-pet] restore: type colour list failed for render ${args.renderId.slice(0, 8)}:`, (err as Error)?.message);
      }
    }
    for (const name of names) {
      if (name && !colourNames.some((have) => have.trim().toLowerCase() === name.trim().toLowerCase())) colourNames.push(name);
    }
    const chosenLc = (args.chosenColorName || "").trim().toLowerCase();
    const seenLc = new Set<string>();
    const toSign: Array<{ name: string; path: string }> = [];
    for (const name of [...names, ...renderable]) {
      const lc = String(name || "").trim().toLowerCase();
      if (!lc || lc === chosenLc || seenLc.has(lc)) continue;
      seenLc.add(lc);
      const path = myPetPreviewPathForColor(args.renderId, name);
      if (existingNames.has(path.split("/").pop() || "")) toSign.push({ name, path });
    }
    if (toSign.length) {
      const signed = await signedMyPetUrls(toSign.map((entry) => entry.path), STOREFRONT_PREVIEW_TTL_SECONDS).catch(() => ({} as Record<string, string>));
      for (const entry of toSign) {
        if (signed[entry.path]) map[entry.name] = signed[entry.path];
      }
    }
  } catch (err) {
    console.warn(`[my-pet] restore: candidate lookup failed for render ${args.renderId.slice(0, 8)}:`, (err as Error)?.message);
  }
  return { urls: map, colourNames };
}

export async function resolveMyPetRenderById(args: {
  shop: string;
  deviceKey: string;
  renderId: string;
}): Promise<{
  renderId: string;
  jobId: string | null;
  previewUrl: string;
  colorName: string | null;
  previewUrlsByColor: Record<string, string>;
  colourNames: string[];
} | null> {
  const [render] = await db.select().from(myPetRenders).where(eq(myPetRenders.id, args.renderId));
  if (!render || render.shopDomain !== args.shop || render.deviceKey !== args.deviceKey) return null;
  const previewUrl = await signedMyPetUrl(render.previewPath, EMAIL_PREVIEW_RETENTION_MS / 1000);
  const collectedColours = await collectExistingPreviewUrlsByColor({
    shop: args.shop,
    renderId: render.id,
    candidateId: render.candidateId,
    shopifyProductId: render.shopifyProductId,
    chosenColorName: render.colorId,
    chosenPreviewPath: render.previewPath,
  });
  const previewUrlsByColor = collectedColours.urls;
  console.log(
    `[my-pet] restore response renderId=${render.id.slice(0, 8)} ` +
      `chosenColor=${render.colorId || "?"} ` +
      `includedColours=[${Object.keys(previewUrlsByColor).join(",")}] ` +
      `mapSize=${Object.keys(previewUrlsByColor).length}`,
  );
  return { renderId: render.id, jobId: render.jobId, previewUrl, colorName: render.colorId, previewUrlsByColor, colourNames: collectedColours.colourNames };
}

/**
 * Designs this device already generated for one product, newest first.
 * The colour map is not included — selecting a row reuses resolve-render.
 * Retention matches the sweep: 7 days, or 30 days when the design was emailed.
 * Rows whose preview file is already gone are skipped.
 */
export async function listMyPetRendersForDevice(args: {
  shop: string;
  deviceKey: string;
  shopifyProductId: string;
}): Promise<Array<{
  renderId: string;
  jobId: string | null;
  createdAt: string;
  thumbnailUrl: string;
  heroUrl: string;
  colorName: string | null;
  sizeName: string | null;
}>> {
  const rows = await db
    .select()
    .from(myPetRenders)
    .where(and(
      eq(myPetRenders.shopDomain, args.shop),
      eq(myPetRenders.deviceKey, args.deviceKey),
      eq(myPetRenders.shopifyProductId, args.shopifyProductId),
    ))
    .orderBy(desc(myPetRenders.createdAt));
  if (!rows.length) return [];

  const plainCutoff = Date.now() - PHOTO_RETENTION_MS;
  const emailCutoff = Date.now() - EMAIL_PREVIEW_RETENTION_MS;
  const olderIds = rows.filter((row) => row.createdAt.getTime() < plainCutoff).map((row) => row.id);
  const emailed = new Set<string>();
  if (olderIds.length) {
    const captures = await db
      .select({ renderId: myPetEmailCaptures.renderId })
      .from(myPetEmailCaptures)
      .where(inArray(myPetEmailCaptures.renderId, olderIds));
    for (const capture of captures) emailed.add(capture.renderId);
  }

  const kept = rows.filter((row) => {
    const at = row.createdAt.getTime();
    if (at >= plainCutoff) return true;
    return emailed.has(row.id) && at >= emailCutoff;
  });

  const listed = await Promise.all(kept.map(async (row) => {
    const exists = await myPetObjectExists(row.previewPath).catch(() => false);
    if (!exists) return null;
    try {
      // Show the mockup for the colour saved on the row. Fall back to the
      // generate-time mockup, then the flat artwork.
      let mockupPath = row.previewPath;
      if (row.colorId) {
        const colourPath = myPetPreviewPathForColor(row.id, row.colorId);
        if (await myPetObjectExists(colourPath).catch(() => false)) mockupPath = colourPath;
      }
      // heroUrl is the full composite for the product image. thumbnailUrl
      // is a 256 px square of the same file for the designs picker; the
      // full 1254 px PNG is ~3.6 MB, which is what made the picker rows
      // take ten seconds on a phone.
      let heroUrl: string;
      let thumbnailUrl: string;
      try {
        heroUrl = await signedMyPetUrl(mockupPath, STOREFRONT_PREVIEW_TTL_SECONDS);
        thumbnailUrl = await signedMyPetThumbnail(mockupPath, STOREFRONT_PREVIEW_TTL_SECONDS);
      } catch {
        try {
          heroUrl = await signedLibraryUrl(`my-pet/edited/${row.id}.png`, STOREFRONT_PREVIEW_TTL_SECONDS);
        } catch {
          heroUrl = await signedMyPetUrl(row.previewPath, STOREFRONT_PREVIEW_TTL_SECONDS);
        }
        thumbnailUrl = heroUrl;
      }
      return {
        renderId: row.id,
        jobId: row.jobId,
        createdAt: row.createdAt.toISOString(),
        thumbnailUrl,
        heroUrl,
        colorName: row.colorId,
        sizeName: row.sizeId,
      };
    } catch {
      return null;
    }
  }));
  return listed.filter((row): row is NonNullable<typeof row> => !!row);
}

// ─────────────────────────────────────────────────────────────────────────
// Email save
// ─────────────────────────────────────────────────────────────────────────

function generateToken(): string {
  return randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "").slice(0, 16);
}

export async function sendMyPetEmailSave(args: {
  shop: string;
  deviceKey: string;
  renderId: string;
  email: string;
  marketingConsent: boolean;
  pageUrl: string;
  colorName?: string;
}): Promise<{ ok: true }> {
  const [render] = await db.select().from(myPetRenders).where(eq(myPetRenders.id, args.renderId));
  if (!render || render.shopDomain !== args.shop || render.deviceKey !== args.deviceKey) {
    throw new Error("Design not found");
  }
  const email = args.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Please enter a valid email");

  // Defensive one-shot audit (post-staging-92): hasEmailBonus is a
  // boolean-exists check in checkMyPetCap, and perListingLimit =
  // perListing + (bonus ? emailBonus : 0) — additive ONCE regardless of
  // row count — so a repeat consent=true submission from the same device
  // on the same listing cannot double-grant the +2 bonus. Still, we want
  // to (a) log clearly when a repeat happens so audit trail stays
  // searchable, (b) treat consent as false on repeat so we don't re-fire
  // the Shopify customer upsert / audit-row spam. The underlying mechanic
  // (one-shot bonus) is preserved either way; this just stops wasting an
  // API call and polluting myPetEmailCaptures with "consented 7 times".
  const requestedConsent = !!args.marketingConsent;
  let effectiveConsent = requestedConsent;
  if (requestedConsent && render.shopifyProductId) {
    const alreadyConsented = await hasEmailBonus(args.shop, args.deviceKey, render.shopifyProductId);
    if (alreadyConsented) {
      console.log(
        `[my-pet] email-save repeat consent ignored shop=${args.shop} ` +
          `device=${args.deviceKey.slice(0, 8)} product=${render.shopifyProductId} ` +
          `render=${render.id.slice(0, 8)} — bonus already applied, recording as consent=false`,
      );
      effectiveConsent = false;
    }
  }

  const token = generateToken();

  // Bug 2: the default signedMyPetUrl TTL is 1 hour — fine for URLs used
  // immediately in a page response, but this one gets baked verbatim into the
  // email HTML. An hour after send every email showed a broken image. Sign
  // for the full 30-day email-save retention window instead so the thumbnail
  // works for as long as the saved link itself is valid. Already-sent emails
  // with the old 1hr URL cannot be fixed retroactively (the URL is static
  // text in a delivered email) — this only fixes emails sent from here on.
  // The leave-guard (and any other save) emails the colour the shopper is
  // looking at, not the colour chosen when the design was first generated.
  let previewPath = render.previewPath;
  const colour = args.colorName?.trim();
  if (colour) {
    const colourPath = myPetPreviewPathForColor(render.id, colour);
    const exists = await myPetObjectExists(colourPath).catch(() => false);
    if (exists) previewPath = colourPath;
  }
  const previewUrl = await signedMyPetUrl(previewPath, EMAIL_PREVIEW_RETENTION_MS / 1000);
  const link = withTokenParam(args.pageUrl, token);
  // Send before the capture row. That row is what grants the extra designs,
  // so a Resend rejection must leave the bonus ungranted.
  await sendMyPetSaveEmail(args.shop, email, previewUrl, link);
  await db.insert(myPetEmailCaptures).values({
    shopDomain: args.shop,
    deviceKey: args.deviceKey,
    shopifyProductId: render.shopifyProductId,
    renderId: render.id,
    email,
    marketingConsent: effectiveConsent,
    token,
    expiresAt: new Date(Date.now() + EMAIL_PREVIEW_RETENTION_MS),
  });
  // Shopify customer upsert is skipped on repeat consents (effectiveConsent
  // dropped to false above) so we don't spam Shopify Admin on every save-
  // modal submit — the merchant's customer-with-consent row was already
  // written the first time around.
  void createShopifyCustomerWithConsent(args.shop, email, effectiveConsent);
  return { ok: true };
}

function withTokenParam(pageUrl: string, token: string): string {
  try {
    const url = new URL(pageUrl);
    url.searchParams.set("my_pet_token", token);
    return url.toString();
  } catch {
    const sep = pageUrl.includes("?") ? "&" : "?";
    return `${pageUrl}${sep}my_pet_token=${token}`;
  }
}

async function myPetEmailSenderForShop(shop: string) {
  try {
    const settings = await getMyPetSettings(shop);
    return resolveMyPetEmailSender({
      shopDomain: shop,
      settings: {
        fromName: settings.emailFromName,
        fromAddress: settings.emailFromAddress,
        replyTo: settings.emailReplyTo,
      },
      resendFrom: process.env.RESEND_FROM,
    });
  } catch (err) {
    console.error(`[my-pet] email sender settings unreadable shop=${shop}:`, (err as Error)?.message || err);
    return resolveMyPetEmailSender({ shopDomain: shop, settings: null, resendFrom: process.env.RESEND_FROM });
  }
}

async function sendMyPetSaveEmail(shop: string, email: string, previewUrl: string, link: string): Promise<void> {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) {
    console.error("[my-pet] RESEND_API_KEY not set — cannot send save email");
    throw new MyPetEmailSendError("Email service is not configured");
  }
  const sender = await myPetEmailSenderForShop(shop);
  const payload: Record<string, unknown> = {
    from: sender.from,
    to: [email],
    subject: "Your My Pet design is saved",
    html:
      `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:20px">` +
      `<h2 style="text-align:center">Your design is saved</h2>` +
      `<img src="${previewUrl}" alt="Your design" style="width:100%;border-radius:8px;margin:16px 0" />` +
      `<p style="text-align:center"><a href="${link}" style="display:inline-block;background:#111;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none">Continue where you left off</a></p>` +
      `<p style="color:#666;text-align:center;font-size:13px">This link works for 30 days, on any device.</p>` +
      `</div>`,
  };
  if (sender.replyTo) payload.reply_to = sender.replyTo;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`[my-pet] email-save resend failed shop=${shop} status=${res.status} body=${text.slice(0, 500)}`);
    throw new MyPetEmailSendError(`Resend error: ${text.slice(0, 200)}`);
  }
}

async function createShopifyCustomerWithConsent(shop: string, email: string, marketingConsent: boolean): Promise<void> {
  try {
    const installation = await storage.getShopifyInstallationByShop(shop);
    if (!installation?.accessToken) return;
    const query = `mutation($input: CustomerInput!) {
      customerCreate(input: $input) {
        customer { id }
        userErrors { field message }
      }
    }`;
    const input: Record<string, unknown> = { email };
    if (marketingConsent) {
      input.emailMarketingConsent = { marketingState: "SUBSCRIBED", marketingOptInLevel: "SINGLE_OPT_IN" };
    }
    const res = await fetch(`https://${shop}/admin/api/2025-10/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": installation.accessToken },
      body: JSON.stringify({ query, variables: { input } }),
    });
    const json = await res.json().catch(() => ({}));
    const userErrors = json?.data?.customerCreate?.userErrors || [];
    if (userErrors.length && !userErrors.some((e: { message?: string }) => /taken|already/i.test(e.message || ""))) {
      console.warn(`[my-pet] customerCreate userErrors for ${shop}:`, JSON.stringify(userErrors));
    }
  } catch (err) {
    console.warn(`[my-pet] customerCreate failed for ${shop}:`, (err as Error)?.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Resolve by email-saved token
// ─────────────────────────────────────────────────────────────────────────

export async function resolveMyPetEmailToken(token: string): Promise<{
  renderId: string;
  candidateId: string;
  previewUrl: string;
  colorName: string | null;
  sizeId: string | null;
  previewUrlsByColor: Record<string, string>;
} | null> {
  const [capture] = await db.select().from(myPetEmailCaptures).where(eq(myPetEmailCaptures.token, token));
  if (!capture) return null;
  if (capture.expiresAt.getTime() < Date.now()) return null;
  const [render] = await db.select().from(myPetRenders).where(eq(myPetRenders.id, capture.renderId));
  if (!render) return null;
  await db.update(myPetEmailCaptures).set({ resolvedAt: new Date() }).where(eq(myPetEmailCaptures.id, capture.id));
  // STAGING-96 — sign with EMAIL_PREVIEW_RETENTION_MS (30d) so a shopper
  // following the save-email link weeks later doesn't hit an expired URL,
  // and rebuild the per-colour map so swatch clicks on the restored
  // product are CLIENT CACHE HITs instead of 4s /recomposite calls.
  const previewUrl = await signedMyPetUrl(render.previewPath, EMAIL_PREVIEW_RETENTION_MS / 1000);
  const collectedColours = await collectExistingPreviewUrlsByColor({
    shop: render.shopDomain,
    renderId: render.id,
    candidateId: render.candidateId,
    shopifyProductId: render.shopifyProductId,
    chosenColorName: render.colorId,
    chosenPreviewPath: render.previewPath,
  });
  const previewUrlsByColor = collectedColours.urls;
  console.log(
    `[my-pet] email-token restore renderId=${render.id.slice(0, 8)} ` +
      `chosenColor=${render.colorId || "?"} ` +
      `includedColours=[${Object.keys(previewUrlsByColor).join(",")}] ` +
      `mapSize=${Object.keys(previewUrlsByColor).length}`,
  );
  return {
    renderId: render.id,
    candidateId: render.candidateId,
    previewUrl,
    colorName: render.colorId,
    sizeId: render.sizeId,
    previewUrlsByColor,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Retention sweeps — 7-day photos (unless purchased), 30-day email-saved
// previews. Called hourly by registerMyPetRoutes().
// ─────────────────────────────────────────────────────────────────────────

export async function sweepMyPetRetention(): Promise<{ photosDeleted: number; previewsDeleted: number }> {
  let photosDeleted = 0;
  let previewsDeleted = 0;
  try {
    const cutoff = new Date(Date.now() - PHOTO_RETENTION_MS);
    const expired = await db
      .select({ id: myPetPetPhotos.id, storagePath: myPetPetPhotos.storagePath })
      .from(myPetPetPhotos)
      .where(and(sql`${myPetPetPhotos.createdAt} < ${cutoff}`, sql`${myPetPetPhotos.orderId} IS NULL`));
    if (expired.length) {
      await removeMyPetObjects(expired.map((row) => row.storagePath));
      for (const row of expired) {
        await db.delete(myPetPetPhotos).where(eq(myPetPetPhotos.id, row.id));
      }
      photosDeleted = expired.length;
    }
  } catch (err) {
    console.warn("[my-pet] photo sweep failed:", (err as Error)?.message);
  }

  try {
    // Previews with an email save keep 30 days from that save; everything else
    // follows the same 7-day window as the photo it came from.
    const emailCutoff = new Date(Date.now() - EMAIL_PREVIEW_RETENTION_MS);
    const plainCutoff = new Date(Date.now() - PHOTO_RETENTION_MS);
    const rows = await db
      .select({ id: myPetRenders.id, previewPath: myPetRenders.previewPath, createdAt: myPetRenders.createdAt })
      .from(myPetRenders)
      .where(sql`${myPetRenders.createdAt} < ${plainCutoff}`);
    for (const row of rows) {
      const [emailRow] = await db
        .select({ id: myPetEmailCaptures.id })
        .from(myPetEmailCaptures)
        .where(eq(myPetEmailCaptures.renderId, row.id))
        .limit(1);
      const hasEmail = !!emailRow;
      const expired = hasEmail ? row.createdAt < emailCutoff : true;
      if (!expired) continue;
      try {
        await removeMyPetObjects([row.previewPath]);
      } catch {
        // storage object already gone — still clear the row
      }
      await db.delete(myPetRenders).where(eq(myPetRenders.id, row.id));
      previewsDeleted++;
    }
  } catch (err) {
    console.warn("[my-pet] preview sweep failed:", (err as Error)?.message);
  }

  return { photosDeleted, previewsDeleted };
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;

export function startMyPetSweepInterval(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    sweepMyPetRetention().catch((err) => console.error("[my-pet] sweep interval error:", err));
  }, 60 * 60 * 1000);
  sweepTimer.unref?.();
}

/** Marks the photo behind a purchased design as kept (order linked), exempting it from the 7-day sweep. */
export async function markMyPetPhotoPurchased(petPhotoId: string, orderId: string): Promise<void> {
  try {
    await db.update(myPetPetPhotos).set({ orderId }).where(eq(myPetPetPhotos.id, petPhotoId));
  } catch (err) {
    console.warn("[my-pet] markMyPetPhotoPurchased failed:", (err as Error)?.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Order audit (Issue 11)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Pull render ids out of a Shopify order's line-item properties.
 * The storefront ATC in appai-my-pet.js sets `_appai_my_pet_render_id` on every
 * custom cart line, so this is both the trigger ("is this order a My Pet sale?")
 * and the lookup key back to my_pet_renders.
 */
function extractMyPetLineProperties(order: any): Array<{
  renderId: string;
  lineItemId: string | null;
  mockupUrl: string | null;
  jobId: string | null;
}> {
  const out: Array<{ renderId: string; lineItemId: string | null; mockupUrl: string | null; jobId: string | null }> = [];
  const lineItems = Array.isArray(order?.line_items) ? order.line_items : [];
  for (const li of lineItems) {
    const props = Array.isArray(li?.properties) ? li.properties : [];
    let renderId: string | null = null;
    let mockupUrl: string | null = null;
    let jobId: string | null = null;
    for (const p of props) {
      const n = String(p?.name || p?.key || "");
      const v = p?.value == null ? "" : String(p.value);
      if (!v) continue;
      if (n === "_appai_my_pet_render_id") renderId = v;
      else if (n === "_mockup_url" && v.startsWith("https://")) mockupUrl = v;
      else if (n === "_appai_job_id") jobId = v;
    }
    if (renderId) out.push({ renderId, lineItemId: li?.id != null ? String(li.id) : null, mockupUrl, jobId });
  }
  return out;
}

/**
 * On a paid order containing My Pet line(s), write a Shopify order metafield
 * summarising every render on the order (preview URL, render id, Replicate
 * prediction id + URL, candidate, line-item id), and backfill
 * my_pet_renders.shopify_order_id / order_name for admin lookup.
 *
 * The metafield lives at ai_art_studio.my_pet_render_id as JSON. Shopify Admin
 * shows it in the standard metafield panel on the order page — no admin
 * extension required for v1. For richer inline display we'd add a Shopify
 * Admin UI extension later (separate deploy-worthy scope).
 */
export async function recordMyPetSaleForOrder(shop: string, order: any): Promise<{ matched: number; metafieldWritten: boolean }> {
  const entries = extractMyPetLineProperties(order);
  if (entries.length === 0) return { matched: 0, metafieldWritten: false };
  const orderGid = order?.admin_graphql_api_id ? String(order.admin_graphql_api_id) : null;
  const orderId = order?.id != null ? String(order.id) : null;
  const orderName = order?.name ? String(order.name) : null;

  // Enrich each line with DB rows (cheap: at most a handful of renders per order).
  const enriched: Array<{
    renderId: string;
    lineItemId: string | null;
    mockupUrl: string | null;
    jobId: string | null;
    replicatePredictionId: string | null;
    replicatePredictionUrl: string | null;
    candidateId: string | null;
    artStyle: string | null;
    species: string | null;
    petPhotoId: string | null;
  }> = [];
  for (const e of entries) {
    try {
      const [row] = await db.select().from(myPetRenders).where(and(eq(myPetRenders.shopDomain, shop), eq(myPetRenders.id, e.renderId)));
      if (!row) {
        enriched.push({ ...e, replicatePredictionId: null, replicatePredictionUrl: null, candidateId: null, artStyle: null, species: null, petPhotoId: null });
        continue;
      }
      let artStyle: string | null = null;
      let species: string | null = null;
      try {
        const [c] = await db
          .select({ artStyle: designCandidates.artStyle, species: designCandidates.species })
          .from(designCandidates)
          .where(eq(designCandidates.id, row.candidateId));
        artStyle = c?.artStyle ?? null;
        species = c?.species ?? null;
      } catch { /* enrichment only */ }
      enriched.push({
        ...e,
        replicatePredictionId: row.replicatePredictionId,
        replicatePredictionUrl: row.replicatePredictionUrl,
        candidateId: row.candidateId,
        artStyle,
        species,
        petPhotoId: row.petPhotoId,
      });

      // Backfill the reverse lookup on the render row.
      if (orderId) {
        try {
          await db
            .update(myPetRenders)
            .set({ shopifyOrderId: orderId, shopifyOrderName: orderName })
            .where(eq(myPetRenders.id, row.id));
        } catch (err) {
          console.warn("[my-pet] backfill order on render failed:", (err as Error)?.message);
        }
        if (row.petPhotoId) {
          void markMyPetPhotoPurchased(row.petPhotoId, orderId);
        }
      }
    } catch (err) {
      console.warn("[my-pet] recordMyPetSaleForOrder enrichment failed:", (err as Error)?.message);
    }
  }

  // Write the order metafield so merchants see the audit summary in Shopify.
  // Failure here is non-fatal (warning only) — the DB row was already updated.
  let metafieldWritten = false;
  if (orderGid) {
    try {
      const installation = await storage.getShopifyInstallationByShop(shop);
      const accessToken = installation?.accessToken;
      if (accessToken) {
        const payload = {
          version: 1,
          orderName: orderName || null,
          renders: enriched.map((e) => ({
            renderId: e.renderId,
            lineItemId: e.lineItemId,
            mockupUrl: e.mockupUrl,
            jobId: e.jobId,
            replicatePredictionId: e.replicatePredictionId,
            replicatePredictionUrl: e.replicatePredictionUrl,
            candidateId: e.candidateId,
            artStyle: e.artStyle,
            species: e.species,
          })),
        };
        const mutation = `mutation setMetafield($metafields: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $metafields) { userErrors { field message } }
        }`;
        const res = await fetch(`https://${shop}/admin/api/2025-10/graphql.json`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
          body: JSON.stringify({
            query: mutation,
            variables: {
              metafields: [{
                ownerId: orderGid,
                namespace: "ai_art_studio",
                key: "my_pet_render_id",
                type: "json",
                value: JSON.stringify(payload),
              }],
            },
          }),
        });
        const json: any = await res.json().catch(() => ({}));
        const userErrors = json?.data?.metafieldsSet?.userErrors || [];
        if (userErrors.length) {
          console.warn(`[my-pet] metafieldsSet userErrors for order ${orderName || orderId}:`, JSON.stringify(userErrors));
        } else {
          metafieldWritten = true;
        }
      } else {
        console.warn(`[my-pet] no OAuth token for ${shop} — order metafield not written`);
      }
    } catch (err) {
      console.warn("[my-pet] metafieldsSet failed:", (err as Error)?.message);
    }
  }

  console.log(
    `[my-pet] recorded sale shop=${shop} order=${orderName || orderId} ` +
      `lines=${enriched.length} metafield=${metafieldWritten ? "written" : "skipped"}`,
  );
  return { matched: enriched.length, metafieldWritten };
}

/**
 * Admin audit lookup: given a Shopify order id or order name (e.g. "#1234"),
 * return every My Pet render tied to that order with its preview URL (freshly
 * signed), Replicate prediction URL, candidate style, and Supabase paths.
 * Backs the "Order lookup" card in the My Pet settings admin page.
 */
export async function getMyPetOrderDetails(args: { shop: string; orderId?: string | null; orderName?: string | null }): Promise<{
  found: boolean;
  orderId: string | null;
  orderName: string | null;
  renders: Array<{
    renderId: string;
    createdAt: Date;
    previewUrl: string | null;
    previewPath: string;
    candidateId: string;
    artStyle: string | null;
    species: string | null;
    colorName: string | null;
    sizeId: string | null;
    replicatePredictionId: string | null;
    replicatePredictionUrl: string | null;
    petPhotoId: string | null;
    jobId: string | null;
    durationMs: number | null;
    estimatedCostUsd: string | null;
  }>;
  submission: MyPetPrintifyCard | null;
}> {
  const rows = args.orderId
    ? await db.select().from(myPetRenders).where(and(eq(myPetRenders.shopDomain, args.shop), eq(myPetRenders.shopifyOrderId, args.orderId)))
    : args.orderName
      ? await db.select().from(myPetRenders).where(and(eq(myPetRenders.shopDomain, args.shop), eq(myPetRenders.shopifyOrderName, args.orderName)))
      : [];
  if (rows.length === 0) {
    return { found: false, orderId: args.orderId ?? null, orderName: args.orderName ?? null, renders: [], submission: null };
  }

  const renders = await Promise.all(
    rows.map(async (row) => {
      let previewUrl: string | null = null;
      try { previewUrl = await signedMyPetUrl(row.previewPath, STOREFRONT_PREVIEW_TTL_SECONDS); } catch { previewUrl = null; }
      let artStyle: string | null = null;
      let species: string | null = null;
      try {
        const [c] = await db
          .select({ artStyle: designCandidates.artStyle, species: designCandidates.species })
          .from(designCandidates)
          .where(eq(designCandidates.id, row.candidateId));
        artStyle = c?.artStyle ?? null;
        species = c?.species ?? null;
      } catch { /* enrichment only */ }
      return {
        renderId: row.id,
        createdAt: row.createdAt,
        previewUrl,
        previewPath: row.previewPath,
        candidateId: row.candidateId,
        artStyle,
        species,
        colorName: row.colorId,
        sizeId: row.sizeId,
        replicatePredictionId: row.replicatePredictionId,
        replicatePredictionUrl: row.replicatePredictionUrl,
        petPhotoId: row.petPhotoId,
        jobId: row.jobId,
        durationMs: row.durationMs,
        estimatedCostUsd: row.estimatedCostUsd,
      };
    }),
  );
  const submission = await lookupMyPetPrintifySubmission(rows[0].shopifyOrderId);
  return {
    found: true,
    orderId: rows[0].shopifyOrderId,
    orderName: rows[0].shopifyOrderName,
    renders,
    submission,
  };
}
