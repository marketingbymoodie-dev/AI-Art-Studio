/**
 * Fill design title and a fresh mockup on creator order lines.
 * New lines already store the cart properties. Older lines are recovered
 * from the generation job and the My Pet render.
 */
import { inArray } from "drizzle-orm";
import { generationJobs, myPetRenders } from "@shared/schema";
import { db } from "./db";
import {
  designTitleFromStoredState,
  httpsUrlOrNull,
  renderIdFromDesignState,
  type OrderLineDesign,
} from "./creator-order-design";
import { signedMyPetUrls } from "./my-pet-storage";

const PREVIEW_TTL_SECONDS = 60 * 60;

export type OrderLineDesignInput = {
  generationJobId?: string | null;
  designTitle?: string | null;
  mockupUrl?: string | null;
  myPetRenderId?: string | null;
};

export async function designsForOrderLines(
  lines: OrderLineDesignInput[],
): Promise<OrderLineDesign[]> {
  if (lines.length === 0) return [];

  const jobIds = [
    ...new Set(lines.map((line) => line.generationJobId).filter((id): id is string => !!id)),
  ];
  const jobs =
    jobIds.length === 0
      ? []
      : await db
          .select({
            id: generationJobs.id,
            designImageUrl: generationJobs.designImageUrl,
            thumbnailUrl: generationJobs.thumbnailUrl,
            designState: generationJobs.designState,
          })
          .from(generationJobs)
          .where(inArray(generationJobs.id, jobIds));
  const jobById = new Map(jobs.map((job) => [job.id, job]));

  const renderIds = new Set<string>();
  for (const line of lines) {
    if (line.myPetRenderId) renderIds.add(line.myPetRenderId);
    const job = line.generationJobId ? jobById.get(line.generationJobId) : null;
    const fromJob = renderIdFromDesignState(job?.designState);
    if (fromJob) renderIds.add(fromJob);
  }

  const renders =
    renderIds.size === 0
      ? []
      : await db
          .select({ id: myPetRenders.id, previewPath: myPetRenders.previewPath })
          .from(myPetRenders)
          .where(inArray(myPetRenders.id, [...renderIds]));

  const pathByRender = new Map(
    renders.filter((row) => row.previewPath).map((row) => [row.id, row.previewPath as string]),
  );
  let signedByPath: Record<string, string> = {};
  const paths = [...pathByRender.values()];
  if (paths.length > 0) {
    try {
      signedByPath = await signedMyPetUrls(paths, PREVIEW_TTL_SECONDS);
    } catch (err) {
      console.warn("[creator-order-design] preview sign failed:", (err as Error)?.message);
    }
  }

  return lines.map((line) => {
    const job = line.generationJobId ? jobById.get(line.generationJobId) : null;
    const renderId = line.myPetRenderId || renderIdFromDesignState(job?.designState);
    const path = renderId ? pathByRender.get(renderId) : null;
    const fresh = path ? httpsUrlOrNull(signedByPath[path]) : null;
    const stored = httpsUrlOrNull(line.mockupUrl);
    const fromJob =
      httpsUrlOrNull(job?.designImageUrl) || httpsUrlOrNull(job?.thumbnailUrl);
    const storedTitle = String(line.designTitle || "").trim();
    return {
      designTitle: storedTitle || designTitleFromStoredState(job?.designState),
      mockupUrl: fresh || stored || fromJob,
      myPetRenderId: renderId,
    };
  });
}
