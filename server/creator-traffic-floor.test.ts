import { describe, expect, it } from "vitest";
import {
  crossedTrafficFloor,
  referredTrafficFloor,
  trafficFloorWarning,
} from "./creator-traffic-floor";

describe("referred traffic floor", () => {
  it("starts at 25 and adds 20 per recorded order", () => {
    expect(referredTrafficFloor(0)).toBe(25);
    expect(referredTrafficFloor(1)).toBe(45);
    expect(referredTrafficFloor(4)).toBe(105);
  });

  it("warns only once the count is over the floor", () => {
    expect(trafficFloorWarning(25, 0)).toBe(false);
    expect(trafficFloorWarning(26, 0)).toBe(true);
    expect(trafficFloorWarning(45, 1)).toBe(false);
    expect(trafficFloorWarning(46, 1)).toBe(true);
  });

  it("treats the step from at-or-under to over as one crossing", () => {
    expect(crossedTrafficFloor(26, 0)).toBe(true);
    expect(crossedTrafficFloor(27, 0)).toBe(false);
    expect(crossedTrafficFloor(46, 1)).toBe(true);
    expect(crossedTrafficFloor(25, 0)).toBe(false);
  });
});
