import fs from "fs";
import path from "path";
import { chromium } from "@playwright/test";

export default async function globalSetup() {
  const file = path.resolve("tests/.mypet-session.json");
  if (!fs.existsSync(file)) {
    throw new Error("Missing tests/.mypet-session.json. Save a Pet Stage My Pet session before running.");
  }
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: file });
  const page = await context.newPage();
  await page.goto("https://petstage.myshopify.com/products/nice-socks-take-them-off-softstyle-tee-softstyle", {
    waitUntil: "domcontentloaded",
  });
  const password = page.getByRole("textbox", { name: "Enter store password" });
  const gated = await password.waitFor({ state: "visible", timeout: 8_000 }).then(() => true).catch(() => false);
  if (gated) {
    const secret = process.env.STOREFRONT_PASSWORD || process.env.SHOPIFY_STOREFRONT_PASSWORD || "";
    if (!secret) {
      await browser.close();
      throw new Error("Pet Stage is password protected. Set STOREFRONT_PASSWORD.");
    }
    await password.fill(secret);
    await page.getByRole("button", { name: "Enter" }).click();
    await page.waitForLoadState("domcontentloaded");
    if (await password.isVisible().catch(() => false)) {
      await browser.close();
      throw new Error("Pet Stage storefront password was rejected. Set STOREFRONT_PASSWORD.");
    }
  }
  await context.storageState({ path: file });
  await browser.close();
}
