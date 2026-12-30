/**
 * Admin reads for My Pet prompt logs and tries-per-source-design.
 * Read-only. Does not change generation or prompt assembly.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import {
  assembleMyPetPrompt,
  type MyPetPromptPart,
} from "@shared/myPetSettings";
import { designProducts, myPetGenerationRuns, myPetRenders } from "@shared/schema";
import { db } from "./db";
import { lookupSourceDesignForListing } from "./my-pet-source-design";

export const MY_PET_PROMPT_PREDATES_LOGGING = "Not available — this run predates prompt logging";

export type MyPetAdminRunRow = {
  id: string;
  createdAt: string;
  finishedAt: string | null;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  shopifyProductId: string;
  candidateId: string | null;
  sourceDesignHandle: string | null;
  sourceDesignProductId: string | null;
  sourceDesignTitle: string | null;
  renderModel: string | null;
  renderQuality: string | null;
  hasPrompt: boolean;
  purchased: boolean;
};

export type MyPetAdminRunDetail = MyPetAdminRunRow & {
  finalPrompt: string | null;
  promptUnavailableReason: string | null;
  promptBreakdown: MyPetPromptPart[] | null;
  promptExact: boolean;
};

export type MyPetSourceDesignStats = {
  sourceDesignHandle: string;
  sourceDesignProductId: string;
  title: string | null;
  tries: number;
  purchased: number;
};

function asIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function sourceForRun(shop: string, shopifyProductId: string, storedHandle: string | null, storedProductId: string | null) {
  if (storedHandle && storedProductId) {
    return { handle: storedHandle, productId: storedProductId, title: null as string | null };
  }
  const looked = await lookupSourceDesignForListing(shop, shopifyProductId);
  return {
    handle: storedHandle || looked?.handle || null,
    productId: storedProductId || looked?.shopifyProductId || shopifyProductId,
    title: looked?.title || null,
  };
}

export async function listMyPetAdminRuns(shop: string, limit = 50): Promise<MyPetAdminRunRow[]> {
  const cap = Math.min(200, Math.max(1, Math.round(limit) || 50));
  const rows = await db
    .select()
    .from(myPetGenerationRuns)
    .where(eq(myPetGenerationRuns.shopDomain, shop))
    .orderBy(desc(myPetGenerationRuns.createdAt))
    .limit(cap);
  const renderIds = rows
    .map((row) => {
      const result = row.result && typeof row.result === "object" ? row.result as Record<string, unknown> : null;
      return typeof result?.renderId === "string" ? result.renderId : "";
    })
    .filter(Boolean);
  const purchased = new Set<string>();
  if (renderIds.length) {
    const renders = await db
      .select({ id: myPetRenders.id, shopifyOrderId: myPetRenders.shopifyOrderId })
      .from(myPetRenders)
      .where(eq(myPetRenders.shopDomain, shop));
    for (const render of renders) {
      if (render.shopifyOrderId) purchased.add(render.id);
    }
  }
  const out: MyPetAdminRunRow[] = [];
  for (const row of rows) {
    const source = await sourceForRun(shop, row.shopifyProductId, row.sourceDesignHandle, row.sourceDesignProductId);
    const result = row.result && typeof row.result === "object" ? row.result as Record<string, unknown> : null;
    const renderId = typeof result?.renderId === "string" ? result.renderId : "";
    out.push({
      id: row.id,
      createdAt: asIso(row.createdAt) || "",
      finishedAt: asIso(row.finishedAt),
      status: row.status,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      shopifyProductId: row.shopifyProductId,
      candidateId: row.candidateId,
      sourceDesignHandle: source.handle,
      sourceDesignProductId: source.productId,
      sourceDesignTitle: source.title,
      renderModel: row.renderModel,
      renderQuality: row.renderQuality,
      hasPrompt: Boolean(row.finalPrompt),
      purchased: Boolean(renderId && purchased.has(renderId)),
    });
  }
  return out;
}

async function reconstructWouldHaveSent(shop: string, row: typeof myPetGenerationRuns.$inferSelect): Promise<{
  prompt: string;
  parts: MyPetPromptPart[];
  model: string;
  quality: string;
  handle: string | null;
} | null> {
  const candidateId = row.candidateId;
  if (!candidateId) return null;
  try {
    const { getEligibleCandidateForMyPet, getMyPetSettings, MY_PET_REPLICATE_MODEL } = await import("./my-pet");
    const [candidate, settings, source] = await Promise.all([
      getEligibleCandidateForMyPet(shop, candidateId),
      getMyPetSettings(shop),
      lookupSourceDesignForListing(shop, row.shopifyProductId),
    ]);
    const assembled = assembleMyPetPrompt(settings, {
      species: candidate.species,
      artStyle: candidate.artStyle,
      punchline: candidate.punchline,
    }, {
      poseNote: candidate.poseNote,
      keepElements: candidate.keepElements,
      designNotes: candidate.myPetDesignNotes,
      sourceDesignHandle: source?.handle || row.sourceDesignHandle || undefined,
      inkOnly: candidate.inkOnly === true,
    });
    return {
      prompt: assembled.prompt,
      parts: assembled.parts,
      model: MY_PET_REPLICATE_MODEL,
      quality: settings.renderParams.quality,
      handle: source?.handle || row.sourceDesignHandle,
    };
  } catch {
    return null;
  }
}

export async function getMyPetAdminRun(shop: string, runId: string): Promise<MyPetAdminRunDetail | null> {
  const [row] = await db
    .select()
    .from(myPetGenerationRuns)
    .where(and(eq(myPetGenerationRuns.shopDomain, shop), eq(myPetGenerationRuns.id, runId)))
    .limit(1);
  if (!row) return null;
  const source = await sourceForRun(shop, row.shopifyProductId, row.sourceDesignHandle, row.sourceDesignProductId);
  const result = row.result && typeof row.result === "object" ? row.result as Record<string, unknown> : null;
  const renderId = typeof result?.renderId === "string" ? result.renderId : "";
  let purchased = false;
  if (renderId) {
    const [render] = await db
      .select({ shopifyOrderId: myPetRenders.shopifyOrderId })
      .from(myPetRenders)
      .where(and(eq(myPetRenders.shopDomain, shop), eq(myPetRenders.id, renderId)))
      .limit(1);
    purchased = Boolean(render?.shopifyOrderId);
  }
  const storedParts = Array.isArray(row.promptBreakdown) ? row.promptBreakdown as MyPetPromptPart[] : null;
  if (row.finalPrompt) {
    return {
      id: row.id,
      createdAt: asIso(row.createdAt) || "",
      finishedAt: asIso(row.finishedAt),
      status: row.status,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      shopifyProductId: row.shopifyProductId,
      candidateId: row.candidateId,
      sourceDesignHandle: source.handle,
      sourceDesignProductId: source.productId,
      sourceDesignTitle: source.title,
      renderModel: row.renderModel,
      renderQuality: row.renderQuality,
      hasPrompt: true,
      purchased,
      finalPrompt: row.finalPrompt,
      promptUnavailableReason: null,
      promptBreakdown: storedParts,
      promptExact: row.status === "complete" || Boolean(row.renderModel),
    };
  }
  const predates = !row.candidateId && !row.finalPrompt;
  if (predates) {
    return {
      id: row.id,
      createdAt: asIso(row.createdAt) || "",
      finishedAt: asIso(row.finishedAt),
      status: row.status,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      shopifyProductId: row.shopifyProductId,
      candidateId: row.candidateId,
      sourceDesignHandle: source.handle,
      sourceDesignProductId: source.productId,
      sourceDesignTitle: source.title,
      renderModel: row.renderModel,
      renderQuality: row.renderQuality,
      hasPrompt: false,
      purchased,
      finalPrompt: null,
      promptUnavailableReason: MY_PET_PROMPT_PREDATES_LOGGING,
      promptBreakdown: null,
      promptExact: false,
    };
  }
  const reconstructed = await reconstructWouldHaveSent(shop, row);
  return {
    id: row.id,
    createdAt: asIso(row.createdAt) || "",
    finishedAt: asIso(row.finishedAt),
    status: row.status,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    shopifyProductId: row.shopifyProductId,
    candidateId: row.candidateId,
    sourceDesignHandle: source.handle || reconstructed?.handle || null,
    sourceDesignProductId: source.productId,
    sourceDesignTitle: source.title,
    renderModel: row.renderModel || reconstructed?.model || null,
    renderQuality: row.renderQuality || reconstructed?.quality || null,
    hasPrompt: Boolean(reconstructed?.prompt),
    purchased,
    finalPrompt: reconstructed?.prompt || null,
    promptUnavailableReason: reconstructed ? null : MY_PET_PROMPT_PREDATES_LOGGING,
    promptBreakdown: reconstructed?.parts || null,
    promptExact: false,
  };
}

export async function listMyPetTriesPerSourceDesign(shop: string): Promise<MyPetSourceDesignStats[]> {
  const runs = await db
    .select({
      shopifyProductId: myPetGenerationRuns.shopifyProductId,
      sourceDesignHandle: myPetGenerationRuns.sourceDesignHandle,
      sourceDesignProductId: myPetGenerationRuns.sourceDesignProductId,
      result: myPetGenerationRuns.result,
    })
    .from(myPetGenerationRuns)
    .where(eq(myPetGenerationRuns.shopDomain, shop));

  const listings = await db
    .select({
      handle: designProducts.handle,
      shopifyProductId: designProducts.shopifyProductId,
      title: designProducts.title,
    })
    .from(designProducts)
    .where(eq(designProducts.shop, shop));
  const listingByProduct = new Map(listings.map((row) => [String(row.shopifyProductId || ""), row]));

  const purchasedRenderIds = new Set<string>();
  const purchased = await db
    .select({ id: myPetRenders.id })
    .from(myPetRenders)
    .where(and(eq(myPetRenders.shopDomain, shop), sql`${myPetRenders.shopifyOrderId} is not null`));
  for (const row of purchased) purchasedRenderIds.add(row.id);

  const stats = new Map<string, MyPetSourceDesignStats>();
  for (const run of runs) {
    const listing = listingByProduct.get(String(run.shopifyProductId || ""));
    const handle = String(run.sourceDesignHandle || listing?.handle || "").trim();
    const productId = String(run.sourceDesignProductId || listing?.shopifyProductId || run.shopifyProductId || "").trim();
    if (!handle || !productId) continue;
    const key = `${handle}::${productId}`;
    const current = stats.get(key) || {
      sourceDesignHandle: handle,
      sourceDesignProductId: productId,
      title: listing?.title || null,
      tries: 0,
      purchased: 0,
    };
    current.tries += 1;
    const result = run.result && typeof run.result === "object" ? run.result as Record<string, unknown> : null;
    const renderId = typeof result?.renderId === "string" ? result.renderId : "";
    if (renderId && purchasedRenderIds.has(renderId)) current.purchased += 1;
    stats.set(key, current);
  }
  return [...stats.values()];
}
