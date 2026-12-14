/**
 * Petposterous referral activity. Visits, generations, and add-to-carts that
 * carry the referral cookie are stored on the same creator_events rows the
 * monthly report counts. Mini-store events keep their own writer.
 */
import { lookupCreatorByUsername } from "./creator-host";
import {
  affiliateRefStillOpen,
  isPetposterousAffiliateShop,
  type AffiliateChannel,
} from "./creator-affiliate";
import { recordCreatorEvent, rollupCreatorDailyStats, upsertCreatorSession, utcDayKey } from "./creator-analytics";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function recordAffiliateReferralEvent(params: {
  shop: string;
  username: string;
  kind: "visit" | "atc" | "generation";
  channel?: AffiliateChannel | null;
  refAtSec?: number | null;
  sessionId?: string | null;
  generationJobId?: string | null;
  productTypeId?: number | null;
}): Promise<boolean> {
  if (!isPetposterousAffiliateShop(params.shop)) return false;
  if (!affiliateRefStillOpen(params.refAtSec)) return false;
  const creator = await lookupCreatorByUsername(params.username);
  if (!creator) return false;

  const channel = params.channel === "ad" ? "ad" : "organic";
  const sessionId =
    params.sessionId && UUID_RE.test(params.sessionId) ? params.sessionId : null;

  if (params.kind === "visit") {
    const session = await upsertCreatorSession({
      creatorId: creator.id,
      sessionId,
    });
    if (!session.created) return true;
    await recordCreatorEvent({
      creatorId: creator.id,
      sessionId: session.sessionId,
      eventType: "page_view",
      metadata: { source: "petposterous-ref", channel },
    });
    return true;
  }

  await recordCreatorEvent({
    creatorId: creator.id,
    sessionId,
    eventType: params.kind === "generation" ? "generation" : "atc",
    generationJobId: params.generationJobId || null,
    productTypeId: params.productTypeId ?? null,
    metadata: { source: "petposterous-ref", channel },
  });
  if (params.kind === "generation") {
    await rollupCreatorDailyStats({ day: utcDayKey(), creatorId: creator.id }).catch((err) => {
      console.warn("[creator-affiliate] generation rollup failed:", (err as Error)?.message);
    });
    await import("./creator-traffic-floor-alert")
      .then(({ noteReferredGenerationFloor }) => noteReferredGenerationFloor(creator.id))
      .catch((err) => {
        console.warn("[creator-affiliate] traffic floor check failed:", (err as Error)?.message);
      });
  }
  return true;
}
