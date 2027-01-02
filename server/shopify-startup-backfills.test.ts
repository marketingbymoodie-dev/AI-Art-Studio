import { describe, expect, it } from "vitest";
import { enqueueShopifyStartupBackfill } from "./shopify-startup-backfills";

describe("enqueueShopifyStartupBackfill", () => {
  it("runs one job at a time and continues after a failure", async () => {
    const order: string[] = [];
    let releaseFirst: () => void = () => {};
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const started = enqueueShopifyStartupBackfill(async () => {
      order.push("a-start");
      await first;
      order.push("a-end");
    });
    const failed = enqueueShopifyStartupBackfill(async () => {
      order.push("b");
      throw new Error("shopify down");
    });
    const followed = enqueueShopifyStartupBackfill(async () => {
      order.push("c");
    });

    await Promise.resolve();
    expect(order).toEqual(["a-start"]);
    releaseFirst();
    await started;
    await expect(failed).rejects.toThrow("shopify down");
    await followed;
    expect(order).toEqual(["a-start", "a-end", "b", "c"]);
  });
});
