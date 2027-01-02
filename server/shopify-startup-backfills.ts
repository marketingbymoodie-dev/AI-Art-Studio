/**
 * Shopify copy backfills. They walk every listing and are safe to repeat:
 * a product that already matches is skipped. They run after the server is
 * listening so a slow shop cannot hold the health check. One run at a time.
 */
const tag = "[startup-backfill]";

let tail: Promise<void> = Promise.resolve();

export function enqueueShopifyStartupBackfill(run: () => Promise<void>): Promise<void> {
  const job = tail.then(run, run);
  tail = job.then(() => undefined, () => undefined);
  return job;
}

async function runMyPetMetafields(): Promise<void> {
  console.log(`${tag} my pet metafields start`);
  try {
    const { backfillUnsetMyPetEnabled } = await import("./my-pet-metafields");
    const n = await backfillUnsetMyPetEnabled();
    console.log(`${tag} my pet metafields finish set=${n.set} skipped=${n.skipped} failed=${n.failed}`);
  } catch (err) {
    console.error(`${tag} my pet metafields failed: ${err instanceof Error ? err.message : err}`);
  }
}

async function runGarmentAccordion(): Promise<void> {
  console.log(`${tag} garment accordion start`);
  try {
    const { backfillGarmentAccordionMetafields, ensureGarmentAccordionDefinitionsForAllShops } = await import("./garment-accordion-metafields");
    const defs = await ensureGarmentAccordionDefinitionsForAllShops();
    const n = await backfillGarmentAccordionMetafields();
    const failedDefs = defs.filter((row) => row.status === "failed");
    console.log(`${tag} garment accordion finish definitions created=${defs.filter((row) => row.status === "created").length} present=${defs.filter((row) => row.status === "present").length} failed=${failedDefs.length} copy filled=${n.filled} metafields set=${n.set} skipped=${n.skipped} failed=${n.failed}`);
    for (const row of failedDefs) console.warn(`${tag} garment accordion definition ${row.shop} ${row.key}: ${row.error}`);
  } catch (err) {
    console.error(`${tag} garment accordion failed: ${err instanceof Error ? err.message : err}`);
  }
}

async function runFindMySize(): Promise<void> {
  console.log(`${tag} find my size start`);
  try {
    const { backfillFindMySize } = await import("./find-my-size");
    const n = await backfillFindMySize();
    console.log(`${tag} find my size finish charts=${n.charts} guarantee=${n.guarantee}`);
  } catch (err) {
    console.error(`${tag} find my size failed: ${err instanceof Error ? err.message : err}`);
  }
}

export async function runShopifyStartupBackfills(): Promise<void> {
  await runMyPetMetafields();
  await runGarmentAccordion();
  await runFindMySize();
}

/** Queue the three Shopify backfills. A run already in progress finishes first. */
export function startShopifyStartupBackfills(): Promise<void> {
  return enqueueShopifyStartupBackfill(runShopifyStartupBackfills);
}

/** Product-type save refreshes accordion copy without overlapping the startup walk. */
export function refreshGarmentAccordionInBackground(): Promise<void> {
  return enqueueShopifyStartupBackfill(runGarmentAccordion);
}
