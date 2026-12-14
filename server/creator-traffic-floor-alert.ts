/**
 * One admin email the first time a creator's referred generations cross the
 * 30-day floor. Further generations while they stay over do not email again.
 * A later crossing (after sales or the window drop them back under) emails once more.
 * Recipient is FOUNDER_ALERT_EMAIL. Nothing is sent to the creator.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { creatorEvents, creatorOrders, creators } from "@shared/schema";
import { db } from "./db";
import {
  TRAFFIC_FLOOR_WINDOW_MS,
  crossedTrafficFloor,
  referredTrafficFloor,
  trafficFloorWarning,
} from "./creator-traffic-floor";

const TAG = "[creator-traffic-floor]";

export type TrafficGauge = {
  generations: number;
  orders: number;
  floor: number;
  warning: boolean;
};

function since(now = new Date()): Date {
  return new Date(now.getTime() - TRAFFIC_FLOOR_WINDOW_MS);
}

export async function trafficGaugesByCreator(
  now = new Date(),
  creatorId?: string,
): Promise<Map<string, TrafficGauge>> {
  const start = since(now);
  const genRows = await db
    .select({
      creatorId: creatorEvents.creatorId,
      n: sql<number>`count(*)::int`,
    })
    .from(creatorEvents)
    .where(
      and(
        eq(creatorEvents.eventType, "generation"),
        gte(creatorEvents.createdAt, start),
        sql`${creatorEvents.metadata}->>'source' = 'petposterous-ref'`,
        creatorId ? eq(creatorEvents.creatorId, creatorId) : undefined,
      ),
    )
    .groupBy(creatorEvents.creatorId);
  const orderRows = await db
    .select({
      creatorId: creatorOrders.creatorId,
      n: sql<number>`count(*)::int`,
    })
    .from(creatorOrders)
    .where(
      and(
        gte(creatorOrders.createdAt, start),
        creatorId ? eq(creatorOrders.creatorId, creatorId) : undefined,
      ),
    )
    .groupBy(creatorOrders.creatorId);

  const ordersByCreator = new Map(orderRows.map((row) => [row.creatorId, Number(row.n) || 0]));
  const gauges = new Map<string, TrafficGauge>();
  for (const row of genRows) {
    const orders = ordersByCreator.get(row.creatorId) || 0;
    const generations = Number(row.n) || 0;
    gauges.set(row.creatorId, {
      generations,
      orders,
      floor: referredTrafficFloor(orders),
      warning: trafficFloorWarning(generations, orders),
    });
  }
  for (const [creatorId, orders] of ordersByCreator) {
    if (gauges.has(creatorId)) continue;
    gauges.set(creatorId, {
      generations: 0,
      orders,
      floor: referredTrafficFloor(orders),
      warning: false,
    });
  }
  return gauges;
}

async function snapForCreator(creatorId: string): Promise<TrafficGauge> {
  const gauges = await trafficGaugesByCreator(new Date(), creatorId);
  return (
    gauges.get(creatorId) || {
      generations: 0,
      orders: 0,
      floor: referredTrafficFloor(0),
      warning: false,
    }
  );
}

async function setAlertOpen(creatorId: string, open: boolean): Promise<void> {
  await db
    .update(creators)
    .set({ trafficFloorAlertOpen: open })
    .where(eq(creators.id, creatorId));
}

/** Claim the closed flag. Only one caller wins, so a burst sends one email. */
async function claimAlert(creatorId: string): Promise<boolean> {
  const [row] = await db
    .update(creators)
    .set({ trafficFloorAlertOpen: true })
    .where(and(eq(creators.id, creatorId), eq(creators.trafficFloorAlertOpen, false)))
    .returning({ id: creators.id });
  return !!row;
}

async function sendTrafficFloorEmail(creatorId: string, snap: TrafficGauge): Promise<boolean> {
  const to = process.env.FOUNDER_ALERT_EMAIL?.trim();
  const resendKey = process.env.RESEND_API_KEY;
  if (!to || !resendKey) {
    console.warn(`${TAG} FOUNDER_ALERT_EMAIL or RESEND_API_KEY not set — skipping email`);
    return false;
  }
  const [creator] = await db
    .select({ username: creators.username, displayName: creators.displayName })
    .from(creators)
    .where(eq(creators.id, creatorId))
    .limit(1);
  if (!creator) return false;

  const text = [
    `${creator.displayName} (@${creator.username}) crossed the referred-generation floor.`,
    ``,
    `Referred generations (last 30 days): ${snap.generations}`,
    `Floor: ${snap.floor}`,
    `Orders (last 30 days): ${snap.orders}`,
    ``,
    `Floor = 25 + orders × 20. This is a warning only. Nothing was blocked.`,
  ].join("\n");

  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from:
          process.env.SUPPORT_EMAIL_FROM ||
          process.env.CREATOR_EMAIL_FROM ||
          process.env.RESEND_FROM ||
          "AI Art Studio <onboarding@resend.dev>",
        to: [to],
        subject: `[AppAI] Creator traffic floor — @${creator.username}`,
        text,
      }),
    });
    if (!resp.ok) {
      console.error(`${TAG} Resend ${resp.status}:`, await resp.text());
      return false;
    }
    return true;
  } catch (err) {
    console.error(`${TAG} email send failed:`, (err as Error)?.message || err);
    return false;
  }
}

async function emailIfClaimed(creatorId: string, snap: TrafficGauge): Promise<void> {
  const claimed = await claimAlert(creatorId);
  if (!claimed) return;
  const sent = await sendTrafficFloorEmail(creatorId, snap);
  if (!sent) await setAlertOpen(creatorId, false);
}

/** Call after a referred generation is stored. Emails only on the crossing. */
export async function noteReferredGenerationFloor(creatorId: string): Promise<void> {
  const snap = await snapForCreator(creatorId);
  if (!snap.warning) {
    await db
      .update(creators)
      .set({ trafficFloorAlertOpen: false })
      .where(and(eq(creators.id, creatorId), eq(creators.trafficFloorAlertOpen, true)));
    return;
  }

  const [row] = await db
    .select({ open: creators.trafficFloorAlertOpen })
    .from(creators)
    .where(eq(creators.id, creatorId))
    .limit(1);
  const open = !!row?.open;
  const crossed = crossedTrafficFloor(snap.generations, snap.orders);

  if (!open) {
    await emailIfClaimed(creatorId, snap);
    return;
  }
  if (!crossed) return;

  // The flag was still open, but this event is a new crossing (the window or
  // a sale had dropped them under without a generation to clear the flag).
  const [released] = await db
    .update(creators)
    .set({ trafficFloorAlertOpen: false })
    .where(and(eq(creators.id, creatorId), eq(creators.trafficFloorAlertOpen, true)))
    .returning({ id: creators.id });
  if (!released) return;
  await emailIfClaimed(creatorId, snap);
}

/** A new sale can lift the floor. Clear the flag when they are back under it. */
export async function relaxTrafficFloor(creatorId: string): Promise<void> {
  const snap = await snapForCreator(creatorId);
  if (snap.warning) return;
  await db
    .update(creators)
    .set({ trafficFloorAlertOpen: false })
    .where(and(eq(creators.id, creatorId), eq(creators.trafficFloorAlertOpen, true)));
}

/** Drop flags that the 30-day window has already carried back under the floor. */
export async function rearmOpenTrafficFloors(): Promise<void> {
  const open = await db
    .select({ id: creators.id })
    .from(creators)
    .where(eq(creators.trafficFloorAlertOpen, true));
  for (const row of open) {
    await relaxTrafficFloor(row.id);
  }
}
