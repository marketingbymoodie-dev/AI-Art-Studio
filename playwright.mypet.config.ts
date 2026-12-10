import path from "path";
import { fileURLToPath } from "url";
import { defineConfig, devices } from "@playwright/test";

/**
 * Live Pet Stage My Pet regression. No local web server.
 * Headless: npm run test:mypet
 * Headed:   npm run test:mypet -- --headed
 *
 * tests/.mypet-session.json is a real storefront localStorage (gitignored).
 * It is not a mocked backend.
 */
const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  testDir: path.join(root, "tests"),
  testMatch: "mypet-regression.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 150_000,
  globalTimeout: 25 * 60 * 1000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  outputDir: path.join(root, "test-results"),
  globalSetup: path.join(root, "tests", "mypet-global-setup.ts"),
  use: {
    baseURL: "https://petstage.myshopify.com",
    storageState: path.join(root, "tests", ".mypet-session.json"),
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    viewport: { width: 1440, height: 900 },
    ...devices["Desktop Chrome"],
  },
});
