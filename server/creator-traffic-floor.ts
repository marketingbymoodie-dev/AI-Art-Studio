/**
 * Admin warning for referred generations. Not a block, and not shown to creators.
 * Floor over the last 30 days: 25 + (orders × 20).
 * A creator with no sales can generate 25 times before the warning.
 */

export const TRAFFIC_FLOOR_BASE = 25;
export const TRAFFIC_FLOOR_PER_ORDER = 20;
export const TRAFFIC_FLOOR_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function referredTrafficFloor(orders: number): number {
  const n = Number.isFinite(orders) ? Math.max(0, Math.floor(orders)) : 0;
  return TRAFFIC_FLOOR_BASE + n * TRAFFIC_FLOOR_PER_ORDER;
}

/** True when this latest referred generation is the one that went over the floor. */
export function crossedTrafficFloor(generationsAfter: number, orders: number): boolean {
  const floor = referredTrafficFloor(orders);
  const before = generationsAfter - 1;
  return before <= floor && generationsAfter > floor;
}

export function trafficFloorWarning(generations: number, orders: number): boolean {
  return generations > referredTrafficFloor(orders);
}
