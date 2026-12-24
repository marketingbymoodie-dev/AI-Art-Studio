/**
 * Softstyle Dark Heather is an uploaded photograph, not a live white-master
 * recolour. The stored chip 425563 and the photograph both read as slate.
 * Neutral charcoal 454545 matches Printify's Dark Heather mockup.
 * photoExposedWarmTint is not applied: that lift only moves warm pale chips.
 */
import { and, eq } from "drizzle-orm";
import {
  blankNameKey,
  newestUploadedBlank,
  SOFTSTYLE_DARK_HEATHER_HEX,
} from "@shared/colourBlanks";
import { darkHeatherCorrectionAllowed } from "@shared/catalogueMockupRefresh";
import { PETSTAGE_CATALOGUE_SHOP, STAGING_CATALOGUE_SHOP, catalogueShopDomain } from "@shared/operatorCatalogue";
import { SOFTSTYLE_BLUEPRINT_ID } from "@shared/printPlacement";
import { mockupLibraryColours, productTypes } from "@shared/schema";
import { db } from "./db";
import { medianShadingLuminance } from "./mockup-compositor";
import { decodeRgba, maskFromPng, recolorGarment } from "./mockup-library";
import {
  blankLibraryTypeId,
  ensureColourBlankTable,
} from "./colour-blanks";
import {
  panelsForType,
  readLibraryObject,
  storeOperatorConfirmedPhotograph,
} from "./mockup-library-store";

const DARK_HEATHER = "Dark Heather";

function garmentMedianRgb(rgba: Uint8Array, mask: Uint8Array): [number, number, number] {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    rs.push(rgba[i * 4]);
    gs.push(rgba[i * 4 + 1]);
    bs.push(rgba[i * 4 + 2]);
  }
  const mid = (arr: number[]) => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)] ?? 0;
  return [mid(rs), mid(gs), mid(bs)];
}

function alreadyCharcoal(hex: string, rgb: [number, number, number]): boolean {
  const stored = hex.replace(/^#/, "").trim().toUpperCase();
  return stored === SOFTSTYLE_DARK_HEATHER_HEX && Math.abs(rgb[2] - rgb[0]) <= 4;
}

async function correctLibraryType(productTypeId: number): Promise<{ productTypeId: number; corrected: boolean; skipped: string | null }> {
  const libraryId = await blankLibraryTypeId(productTypeId);
  await ensureColourBlankTable();
  await db
    .update(mockupLibraryColours)
    .set({ hex: SOFTSTYLE_DARK_HEATHER_HEX })
    .where(and(
      eq(mockupLibraryColours.productTypeId, libraryId),
      eq(mockupLibraryColours.name, DARK_HEATHER),
    ));

  const panels = await panelsForType(libraryId);
  const scenes = [...new Set(panels.filter((row) => blankNameKey(row.garmentColor) === blankNameKey(DARK_HEATHER)).map((row) => row.panelId))];
  if (!scenes.length) return { productTypeId: libraryId, corrected: false, skipped: "no Dark Heather blank" };

  let corrected = false;
  for (const panelId of scenes) {
    const sceneRows = panels.filter((row) => row.panelId === panelId);
    const chosen = newestUploadedBlank(
      sceneRows.map((row) => ({ ...row, name: row.garmentColor })),
      DARK_HEATHER,
    );
    if (!chosen) continue;
    const photo = await readLibraryObject(chosen.storagePath);
    const decoded = await decodeRgba(photo);
    const mask = await maskFromPng(await readLibraryObject(chosen.maskPath), decoded.width, decoded.height);
    const medianRgb = garmentMedianRgb(decoded.rgba, mask);
    if (alreadyCharcoal(String(chosen.garmentHex || ""), medianRgb)) continue;
    const medianL = medianShadingLuminance(Buffer.from(decoded.rgba), decoded.width, decoded.height, mask);
    const rgba = recolorGarment(decoded.rgba, decoded.width, decoded.height, mask, SOFTSTYLE_DARK_HEATHER_HEX, medianL);
    const png = await (await import("sharp")).default(Buffer.from(rgba), {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
    }).png().toBuffer();
    await storeOperatorConfirmedPhotograph({
      productTypeId: libraryId,
      panelId,
      label: chosen.label,
      garmentColor: DARK_HEATHER,
      garmentHex: SOFTSTYLE_DARK_HEATHER_HEX,
      photo: png,
      mask,
      width: decoded.width,
      height: decoded.height,
      printWidthOfH: Number(chosen.printWidthOfH),
      printHeightOfH: Number(chosen.printHeightOfH),
      printTopOfH: Number(chosen.printTopOfH),
      uploadedBy: "dark-heather-charcoal",
    });
    corrected = true;
  }

  if (libraryId !== productTypeId) {
    await db
      .update(mockupLibraryColours)
      .set({ hex: SOFTSTYLE_DARK_HEATHER_HEX })
      .where(and(
        eq(mockupLibraryColours.productTypeId, productTypeId),
        eq(mockupLibraryColours.name, DARK_HEATHER),
      ));
  }
  return { productTypeId: libraryId, corrected, skipped: corrected ? null : "already charcoal" };
}

/** Staging shops only. Production backends leave the live photograph alone. */
export async function correctSoftstyleDarkHeatherBlanksOnStaging(): Promise<void> {
  if (!darkHeatherCorrectionAllowed()) return;
  const types = await db
    .select({
      id: productTypes.id,
      shop: productTypes.shopifyShopDomain,
      blueprint: productTypes.printifyBlueprintId,
    })
    .from(productTypes)
    .where(eq(productTypes.printifyBlueprintId, SOFTSTYLE_BLUEPRINT_ID));
  const wanted = types.filter((row) => {
    const shop = catalogueShopDomain(row.shop);
    return shop === STAGING_CATALOGUE_SHOP || shop === PETSTAGE_CATALOGUE_SHOP;
  });
  const seen = new Set<number>();
  for (const row of wanted) {
    const libraryId = await blankLibraryTypeId(row.id);
    if (seen.has(libraryId)) {
      await correctLibraryType(row.id);
      continue;
    }
    seen.add(libraryId);
    const result = await correctLibraryType(row.id);
    console.log("[dark-heather]", result);
  }
}
