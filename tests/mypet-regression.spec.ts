import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
import { devices, expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Pet Stage My Pet regression. Uses the gitignored browser session in
 * tests/.mypet-session.json (real localStorage: device key + saved renders).
 * Screenshots are saved on failure by playwright.mypet.config.ts.
 *
 *   npm run test:mypet
 *   npm run test:mypet -- --headed
 */

const SOCKS = "/products/nice-socks-take-them-off-softstyle-tee-softstyle";
const LETTING = "/products/letting-go-softstyle-tee-softstyle";
const SOCKS_GREY_VARIANT = "51388834578689";
const SIZE_LABEL = /\b(S|M|L|XL|2XL|3XL)\b/;
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const DONE_DESIGN = {
  ok: true,
  pending: false,
  jobId: "11111111-1111-4111-8111-111111111111",
  renderId: "22222222-2222-4222-8222-222222222222",
  previewUrl: "https://cdn.shopify.com/s/files/1/0000/0000/files/pet.png",
  previewUrlsByColor: {},
  colorName: "Sport Grey",
  colourNames: ["Sport Grey"],
};

function colourKey(src: string) {
  const file = decodeURIComponent(src.split("?")[0].split("/").pop() || "").toLowerCase();
  const match = file.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-([a-z0-9-]+))?\.png/);
  return match ? match[1] || "base" : file;
}

function colourSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function sameColourKey(a: string, b: string) {
  if (a === b) return true;
  const grey = a === "sport-grey" || a === "light-grey";
  return grey && (b === "sport-grey" || b === "light-grey");
}

function renderIdFromSrc(src: string) {
  const match = src.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match ? match[0].toLowerCase() : "";
}

async function stubCapAllowsAnother(page: Page) {
  await page.route("**/my-pet/cap-status**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      allowed: true,
      perListingCount: 0,
      perListingLimit: 5,
      emailBonusApplied: false,
    }),
  }));
}

async function openStore(page: Page, path: string) {
  let opened = false;
  for (let attempt = 0; attempt < 2 && !opened; attempt++) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    try {
      await page.waitForFunction(() => {
        const text = document.body?.innerText || "";
        return text.includes("password protected") || !!document.querySelector("media-gallery, main, #MainContent");
      }, undefined, { timeout: 20_000 });
      opened = true;
    } catch (err) {
      if (attempt === 1) throw err;
    }
  }
  const password = page.getByRole("textbox", { name: "Enter store password" });
  if (await password.isVisible().catch(() => false)) {
    const secret =
      process.env.STOREFRONT_PASSWORD ||
      process.env.SHOPIFY_STOREFRONT_PASSWORD ||
      "artstudio";
    expect(secret, "Pet Stage is password protected. Set STOREFRONT_PASSWORD.").not.toBe("");
    await password.fill(secret);
    await page.getByRole("button", { name: "Enter" }).click();
    await page.waitForLoadState("domcontentloaded");
    if (await password.isVisible().catch(() => false)) {
      throw new Error("Pet Stage storefront password was rejected. Set STOREFRONT_PASSWORD.");
    }
    const wanted = path.split("?")[0];
    if (!page.url().includes(wanted)) await page.goto(path);
  }
}

async function clickVisibleHero(page: Page) {
  const handle = await page.evaluateHandle(() => {
    const imgs = Array.from(document.querySelectorAll("media-gallery img")).filter(
      (img) => img instanceof HTMLImageElement && !img.closest("dialog, zoom-dialog"),
    ) as HTMLImageElement[];
    let best: HTMLImageElement | null = null;
    let bestArea = 0;
    for (const img of imgs) {
      const slide = img.closest("slideshow-slide, li");
      if (slide?.getAttribute("aria-hidden") === "true") continue;
      const rect = img.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = img;
        bestArea = area;
      }
    }
    return best;
  });
  const img = handle.asElement();
  if (!img) throw new Error("no visible gallery image to zoom");
  await img.click();
  await handle.dispose();
}

async function heroState(page: Page) {
  return page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll("media-gallery img")).filter(
      (img) => img instanceof HTMLImageElement && !img.closest("dialog, zoom-dialog"),
    ) as HTMLImageElement[];
    let best: HTMLImageElement | null = null;
    let bestArea = 0;
    for (const img of imgs) {
      const slide = img.closest("slideshow-slide, li");
      if (slide?.getAttribute("aria-hidden") === "true") continue;
      const rect = img.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = img;
        bestArea = area;
      }
    }
    const img = best || imgs[0];
    if (!(img instanceof HTMLImageElement)) return null;
    const spinner = Array.from(document.querySelectorAll(
      ".appai-my-pet-hero-wait, .appai-my-pet-restore, .appai-my-pet-opening",
    )).some((node) => {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width <= 8 || rect.height <= 8) return false;
      const heroRect = img.getBoundingClientRect();
      return rect.bottom > heroRect.top + 8 && rect.top < heroRect.bottom - 8
        && rect.right > heroRect.left + 8 && rect.left < heroRect.right - 8;
    });
    return {
      src: img.currentSrc || img.getAttribute("src") || "",
      alt: img.alt || "",
      preview: img.getAttribute("data-appai-my-pet-preview") === "true",
      complete: !!(img.complete && img.naturalWidth > 0),
      spinner,
    };
  });
}

async function waitForSavedDesign(page: Page) {
  let last = "no hero";
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    const state = await heroState(page).catch(() => null);
    if (state) {
      const file = decodeURIComponent((state.src.split("?")[0].split("/").pop() || "")).slice(0, 90);
      last = `complete=${state.complete} spinner=${state.spinner} preview=${state.preview} file=${file}`;
      if (state.complete && renderIdFromSrc(state.src) && state.preview) return state;
    }
    await page.waitForTimeout(300);
  }
  throw new Error(`saved design did not settle (${last})`);
}

async function mainPicker(page: Page) {
  const matched = page.locator('variant-picker[data-template-product-match="true"]').first();
  if (await matched.count()) return matched;
  return page.locator("variant-picker").first();
}

async function thumbRenderId(thumb: Locator) {
  const src = await thumb.locator("img").first().evaluate((img) => {
    const el = img as HTMLImageElement;
    return el.currentSrc || el.getAttribute("src") || "";
  });
  return renderIdFromSrc(src || "");
}

async function settledHeroRenderId(page: Page) {
  const state = await heroState(page);
  if (!state || state.spinner || !state.complete) return "";
  return renderIdFromSrc(state.src);
}

async function settledHeroColourKey(page: Page) {
  const state = await heroState(page);
  if (!state || state.spinner || !state.complete) return "";
  return colourKey(state.src);
}

async function rememberRenderColours(page: Page) {
  const colours = new Map<string, string>();
  await page.route("**/my-pet/renders**", async (route) => {
    const response = await route.fetch();
    let json: { renders?: { renderId?: string; colorName?: string }[] } = {};
    try {
      json = await response.json();
    } catch {
      json = {};
    }
    for (const row of json.renders || []) {
      if (row.renderId && row.colorName) colours.set(String(row.renderId).toLowerCase(), row.colorName);
    }
    await route.fulfill({ response });
  });
  return colours;
}

// The hero colour has to be the one asked for, and stay there. A later
// resolve must not be able to turn a wrong shirt into a pass.
async function expectSettledHeroColour(page: Page, slug: string, renderId = "") {
  let held = 0;
  const deadline = Date.now() + 45_000;
  let last = "";
  const sample = async () => {
    const state = await heroState(page);
    const key = state && !state.spinner && state.complete ? colourKey(state.src) : "";
    const id = state ? renderIdFromSrc(state.src) : "";
    const idNote = renderId && id && id !== renderId ? ` id=${id.slice(0, 8)}` : "";
    last = (key || (state?.spinner ? "spinner" : "empty")) + idNote;
    return !!(key && sameColourKey(key, slug) && (!renderId || id === renderId));
  };
  while (Date.now() < deadline) {
    if (await sample()) {
      held += 1;
      if (held >= 3) return;
    } else {
      held = 0;
    }
    await page.waitForTimeout(200);
  }
  // A single hero read can take longer than the search budget while the
  // page is busy. If that read was already the right shirt, finish the hold.
  // A wrong shirt still fails: the hold resets as soon as the colour moves.
  const holdUntil = Date.now() + 3_000;
  while (held > 0 && held < 3 && Date.now() < holdUntil) {
    await page.waitForTimeout(200);
    if (!(await sample())) break;
    held += 1;
    if (held >= 3) return;
  }
  throw new Error(`hero colour stayed ${last}, wanted ${slug}`);
}

async function colourOptionNames(page: Page) {
  const picker = await mainPicker(page);
  return picker.evaluate((root) => {
    const size = /^(S|M|L|XL|2XL|3XL)$/;
    return Array.from(root.querySelectorAll('fieldset input[type="radio"]'))
      .map((input) => (input as HTMLInputElement).value)
      .filter((value) => value && !size.test(value));
  });
}

async function clickOtherColour(page: Page, avoid: string[]) {
  const names = await colourOptionNames(page);
  const next = names.find((name) => !avoid.some((skip) => sameColourKey(colourSlug(name), colourSlug(skip))));
  if (!next) throw new Error(`no colour other than ${avoid.join(", ")}`);
  await clickColour(page, next);
  return next;
}

async function clickColour(page: Page, name: string) {
  const picker = await mainPicker(page);
  const input = picker.locator(`input[type="radio"][value="${name}"]`).first();
  await input.locator("xpath=ancestor::label[1]").click();
  await expect(input).toBeChecked();
}

async function checkedColour(page: Page) {
  const picker = await mainPicker(page);
  return picker.evaluate((root) => {
    const size = /^(S|M|L|XL|2XL|3XL)$/;
    const inputs = Array.from(root.querySelectorAll('fieldset input[type="radio"]:checked')) as HTMLInputElement[];
    return inputs.map((input) => input.value).find((value) => value && !size.test(value)) || "";
  });
}

async function colourLabel(page: Page) {
  const picker = await mainPicker(page);
  return picker.evaluate((root) => {
    const fields = Array.from(root.querySelectorAll("fieldset"));
    for (const field of fields) {
      const legend = field.querySelector("legend");
      const text = (legend?.textContent || "").replace(/\s+/g, " ").trim();
      if (!/colou?r/i.test(text)) continue;
      const value = field.querySelector(".variant-option__swatch-value");
      return (value?.textContent || text).replace(/\s+/g, " ").trim();
    }
    return "";
  });
}

async function clickColourAndSave(page: Page, name: string) {
  const current = await checkedColour(page);
  if (sameColourKey(colourSlug(current), colourSlug(name))) return;
  const saved = page.waitForResponse(
    (res) => res.url().includes("/my-pet/selection") && res.request().method() === "POST" && res.ok(),
    { timeout: 20_000 },
  );
  await clickColour(page, name);
  await saved;
}

function altNamesColour(alt: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\bon\\s+${escaped}\\s*$`, "i").test(alt);
}

// The visible shirt is the decoded file, not the Color label. The alt may
// name that colour only once currentSrc does too, and it has to stay there.
async function expectVisibleShirtColour(page: Page, name: string) {
  const slug = colourSlug(name);
  let held = 0;
  const deadline = Date.now() + 20_000;
  let last = "";
  const sample = async () => {
    const state = await heroState(page);
    const key = state && !state.spinner && state.complete && state.preview ? colourKey(state.src) : "";
    const altOk = !!(state && altNamesColour(state.alt, name));
    last = `${key || (state?.spinner ? "spinner" : "empty")} alt=${JSON.stringify(state?.alt || "")}`;
    return !!(key && sameColourKey(key, slug) && altOk);
  };
  while (Date.now() < deadline) {
    if (await sample()) {
      held += 1;
      if (held >= 3) return;
    } else {
      held = 0;
    }
    await page.waitForTimeout(200);
  }
  const holdUntil = Date.now() + 3_000;
  while (held > 0 && held < 3 && Date.now() < holdUntil) {
    await page.waitForTimeout(200);
    if (!(await sample())) break;
    held += 1;
    if (held >= 3) return;
  }
  throw new Error(`visible shirt stayed ${last}, wanted ${name}`);
}

async function ensureWhiteThen(page: Page, nextColour: string) {
  const current = await checkedColour(page);
  if (current !== "White") await clickColour(page, "White");
  await expectVisibleShirtColour(page, "White");
  await clickColour(page, nextColour);
  return "white";
}

async function expectColourLeftPrevious(page: Page, previousKey: string) {
  let stale = 0;
  let landed = "";
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const state = await heroState(page);
    const key = colourKey(state.src);
    if (state.spinner || !state.complete) {
      stale = 0;
    } else if (renderIdFromSrc(state.src) && (key !== previousKey || /sport grey/i.test(state.alt))) {
      landed = key || "shown";
      break;
    } else if (key === previousKey) {
      stale += 1;
      expect(stale, "gallery stayed on the previous colour with no spinner").toBeLessThan(4);
    }
    await page.waitForTimeout(250);
  }
  expect(landed, "selected colour never replaced the previous custom preview").not.toBe("");
  return landed;
}

async function doubleTapVisibleHero(page: Page) {
  const handle = await page.evaluateHandle(() => {
    const imgs = Array.from(document.querySelectorAll("media-gallery img")).filter(
      (img) => img instanceof HTMLImageElement && !img.closest("dialog, zoom-dialog"),
    ) as HTMLImageElement[];
    let best: HTMLImageElement | null = null;
    let bestArea = 0;
    for (const img of imgs) {
      const slide = img.closest("slideshow-slide, li");
      if (slide?.getAttribute("aria-hidden") === "true") continue;
      const rect = img.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = img;
        bestArea = area;
      }
    }
    return best;
  });
  const img = handle.asElement();
  if (!img) throw new Error("no visible gallery image to zoom");
  await img.dblclick();
  await handle.dispose();
}

async function emulateTouch(page: Page) {
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await client.send("Emulation.setEmulatedMedia", {
    media: "screen",
    features: [
      { name: "pointer", value: "coarse" },
      { name: "hover", value: "none" },
    ],
  });
  await page.setViewportSize({ width: 390, height: 844 });
}

async function fitZoomState(page: Page) {
  return page.evaluate(() => {
    const img = document.querySelector("dialog[open] img.appai-fit-zoom__img");
    if (!(img instanceof HTMLImageElement)) return null;
    const rect = img.getBoundingClientRect();
    const thumbs = document.querySelector("dialog[open] .dialog-thumbnails-list");
    const strip = document.querySelector("dialog[open] .dialog-zoomed-gallery");
    const hidden = (node: Element | null) => {
      let current: Element | null = node;
      while (current) {
        const style = getComputedStyle(current);
        if (style.display === "none" || style.visibility === "hidden") return true;
        current = current.parentElement;
      }
      if (!node) return true;
      const rect = node.getBoundingClientRect();
      return rect.width < 1 || rect.height < 1;
    };
    return {
      src: img.currentSrc || img.getAttribute("src") || "",
      alt: img.alt || "",
      width: rect.width,
      height: rect.height,
      vw: window.innerWidth,
      vh: window.innerHeight,
      thumbsHidden: hidden(thumbs),
      stripHidden: hidden(strip),
    };
  });
}

function sizeRadios(page: Page) {
  return page.locator('[data-bmp-size-fieldset] input[type="radio"]:checked');
}

test.describe("My Pet on Pet Stage", () => {
  test.beforeEach(async ({ page }) => {
    const js = path.join(path.dirname(fileURLToPath(import.meta.url)), "../extensions/theme-extension/assets/appai-my-pet.js");
    await page.route("**/appai-my-pet.js*", (route) => route.fulfill({
      status: 200,
      contentType: "application/javascript",
      path: js,
    }));
  });

  test("fresh load keeps the saved design for 10s", async ({ page }) => {
    await openStore(page, SOCKS);
    const first = await waitForSavedDesign(page);
    const id = renderIdFromSrc(first.src);
    await page.waitForTimeout(10_000);
    const later = await heroState(page);
    expect(later.preview, "saved design reverted after load").toBe(true);
    expect(later.spinner).toBe(false);
    expect(renderIdFromSrc(later.src)).toBe(id);
    await expect(sizeRadios(page)).toHaveCount(0);
  });

  test("hard refresh keeps the saved design for 10s", async ({ page }) => {
    await openStore(page, SOCKS);
    const first = await waitForSavedDesign(page);
    const id = renderIdFromSrc(first.src);
    await page.reload();
    const refreshed = await waitForSavedDesign(page);
    expect(renderIdFromSrc(refreshed.src)).toBe(id);
    await page.waitForTimeout(10_000);
    const later = await heroState(page);
    expect(later.preview).toBe(true);
    expect(renderIdFromSrc(later.src)).toBe(id);
  });

  test("with and without ?variant= both keep the custom design", async ({ page }) => {
    await openStore(page, SOCKS);
    const plain = await waitForSavedDesign(page);
    await page.waitForTimeout(3_000);
    const plainLater = await heroState(page);
    expect(plainLater.preview).toBe(true);
    expect(renderIdFromSrc(plainLater.src)).toBe(renderIdFromSrc(plain.src));

    await openStore(page, `${SOCKS}?variant=${SOCKS_GREY_VARIANT}`);
    const varied = await waitForSavedDesign(page);
    await page.waitForTimeout(3_000);
    const variedLater = await heroState(page);
    expect(variedLater.preview).toBe(true);
    expect(renderIdFromSrc(variedLater.src)).toBe(renderIdFromSrc(varied.src));
  });

  test("a non-white swatch shows that colour, not the previous one", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    const previous = await ensureWhiteThen(page, "Sport Grey");
    await expectColourLeftPrevious(page, previous);
    expect(await checkedColour(page)).toBe("Sport Grey");
    const settled = await heroState(page);
    expect(settled.preview).toBe(true);
    expect(settled.spinner).toBe(false);
  });

  test("Your designs thumbnails show within 1s and each design uses the selected colour", async ({ page }) => {
    const savedColours = await rememberRenderColours(page);
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    const activeBeforeSwatch = await settledHeroRenderId(page);
    const startColour = await checkedColour(page);
    const nextColour = startColour === "Sport Grey" ? "Red" : "Sport Grey";
    const beforeKey = colourKey((await heroState(page)).src);
    await clickColour(page, nextColour);
    if (beforeKey) await expectColourLeftPrevious(page, beforeKey);
    const button = page.getByRole("button", { name: /Your designs/ });
    await expect(button).toBeVisible();
    const opened = Date.now();
    await button.click();
    const thumbs = page.locator(".appai-my-pet-designs__thumb");
    await expect(thumbs).toHaveCount(2, { timeout: 1_000 });
    expect(Date.now() - opened).toBeLessThanOrEqual(1_000);
    await expect(thumbs).toHaveCount(2);
    for (const thumb of await thumbs.all()) await expect(thumb).toBeVisible();
    if ((await sizeRadios(page).count()) === 0) {
      const active = page.locator('.appai-my-pet-designs__thumb[aria-pressed="true"] .appai-my-pet-designs__pair');
      if (await active.count()) await expect(active.first()).not.toHaveText(SIZE_LABEL);
    }

    const order = await thumbs.count();
    for (let i = 0; i < order; i++) {
      const thumb = thumbs.nth(i);
      const panel = page.locator(".appai-my-pet-designs-backdrop");
      if (!(await panel.isVisible())) {
        await page.getByRole("button", { name: /Your designs/ }).click();
      }
      await expect(thumb).toBeVisible();
      const wasCurrent = (await thumb.getAttribute("aria-pressed")) === "true";
      await expect.poll(() => thumbRenderId(thumb), { timeout: 45_000 }).not.toBe("");
      const thumbId = await thumbRenderId(thumb);
      // The swatch click above saves the new colour onto the design that was
      // already open. The other design keeps the colour from the server.
      const savedName = thumbId === activeBeforeSwatch ? nextColour : (savedColours.get(thumbId) || "");
      expect(savedName, "saved design has a colour").not.toBe("");
      const before = await settledHeroRenderId(page);
      await thumb.click({ force: true });
      await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(thumbId);
      await expectSettledHeroColour(page, colourSlug(savedName), thumbId);
      expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(savedName))).toBe(true);
      if (!wasCurrent) expect(thumbId).not.toBe(before);
    }
  });

  test("each saved design keeps its own colour after another design's swatch changes", async ({ page }) => {
    test.setTimeout(360_000);
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const thumbs = page.locator(".appai-my-pet-designs__thumb");
    await expect(thumbs).toHaveCount(2, { timeout: 15_000 });
    await expect.poll(() => thumbRenderId(thumbs.nth(0)), { timeout: 45_000 }).not.toBe("");
    await expect.poll(() => thumbRenderId(thumbs.nth(1)), { timeout: 45_000 }).not.toBe("");
    const firstId = await thumbRenderId(thumbs.nth(0));
    const secondId = await thumbRenderId(thumbs.nth(1));
    expect(secondId).not.toBe(firstId);

    const names = await colourOptionNames(page);
    const firstColour = names.find((name) => /white/i.test(name)) || names[0];
    const secondColour = names.find((name) => /natural/i.test(name) && !sameColourKey(colourSlug(name), colourSlug(firstColour)))
      || names.find((name) => !sameColourKey(colourSlug(name), colourSlug(firstColour)));
    expect(secondColour, "product has two colours").toBeTruthy();

    async function closeDesigns() {
      const done = page.getByRole("button", { name: "Done" });
      if (await done.isVisible().catch(() => false)) await done.click();
    }

    async function openDesign(id: string) {
      const panel = page.locator(".appai-my-pet-designs-backdrop");
      if (!(await panel.isVisible().catch(() => false))) {
        await page.getByRole("button", { name: /Your designs/ }).click();
      }
      let found = thumbs.first();
      await expect.poll(async () => {
        const count = await thumbs.count();
        for (let i = 0; i < count; i++) {
          if ((await thumbRenderId(thumbs.nth(i))) === id) {
            found = thumbs.nth(i);
            return true;
          }
        }
        return false;
      }, { timeout: 20_000 }).toBe(true);
      await found.click({ force: true });
      return found;
    }

    await openDesign(firstId);
    await closeDesigns();
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(firstId);
    await clickColourAndSave(page, firstColour);
    await expectSettledHeroColour(page, colourSlug(firstColour), firstId);

    await openDesign(secondId);
    await closeDesigns();
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(secondId);
    await clickColourAndSave(page, secondColour!);
    await expectSettledHeroColour(page, colourSlug(secondColour!), secondId);
    await page.waitForTimeout(4_000);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForSavedDesign(page);

    async function expectOwnColour(id: string, colourName: string) {
      const thumb = await openDesign(id);
      await expect(thumb.locator(".appai-my-pet-designs__pair")).toContainText(new RegExp(colourName, "i"));
      const src = await thumb.locator("img").first().evaluate((img) => {
        const el = img as HTMLImageElement;
        return el.currentSrc || el.getAttribute("src") || "";
      });
      expect(sameColourKey(colourKey(src), colourSlug(colourName)), `${id.slice(0, 8)} thumbnail`).toBe(true);
      await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(id);
      await expectSettledHeroColour(page, colourSlug(colourName), id);
      expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(colourName))).toBe(true);
      expect((await colourLabel(page)).toLowerCase()).toContain(colourName.toLowerCase());
    }

    await expectOwnColour(firstId, firstColour);
    await expectOwnColour(secondId, secondColour!);
  });

  test("a third colour on the open design leaves the other design, and revert matches the catalogue photo", async ({ page }) => {
    test.setTimeout(360_000);
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const thumbs = page.locator(".appai-my-pet-designs__thumb");
    await expect(thumbs).toHaveCount(2, { timeout: 15_000 });
    await expect.poll(() => thumbRenderId(thumbs.nth(0)), { timeout: 45_000 }).not.toBe("");
    await expect.poll(() => thumbRenderId(thumbs.nth(1)), { timeout: 45_000 }).not.toBe("");
    const firstId = await thumbRenderId(thumbs.nth(0));
    const secondId = await thumbRenderId(thumbs.nth(1));
    expect(secondId).not.toBe(firstId);

    const names = await colourOptionNames(page);
    const firstColour = names.find((name) => /white/i.test(name)) || names[0];
    const secondColour = names.find((name) => /natural/i.test(name) && !sameColourKey(colourSlug(name), colourSlug(firstColour)))
      || names.find((name) => !sameColourKey(colourSlug(name), colourSlug(firstColour)));
    const thirdColour = names.find((name) => !sameColourKey(colourSlug(name), colourSlug(firstColour)) && !sameColourKey(colourSlug(name), colourSlug(secondColour || "")));
    expect(secondColour, "product has two colours").toBeTruthy();
    expect(thirdColour, "product has a third colour").toBeTruthy();

    async function closeDesigns() {
      const done = page.getByRole("button", { name: "Done" });
      if (await done.isVisible().catch(() => false)) await done.click();
    }

    async function openDesign(id: string) {
      const panel = page.locator(".appai-my-pet-designs-backdrop");
      if (!(await panel.isVisible().catch(() => false))) {
        await page.getByRole("button", { name: /Your designs/ }).click();
      }
      let found = thumbs.first();
      await expect.poll(async () => {
        const count = await thumbs.count();
        for (let i = 0; i < count; i++) {
          if ((await thumbRenderId(thumbs.nth(i))) === id) {
            found = thumbs.nth(i);
            return true;
          }
        }
        return false;
      }, { timeout: 20_000 }).toBe(true);
      await found.click({ force: true });
      return found;
    }

    async function designThumb(id: string) {
      const panel = page.locator(".appai-my-pet-designs-backdrop");
      if (!(await panel.isVisible().catch(() => false))) {
        await page.getByRole("button", { name: /Your designs/ }).click();
      }
      let found = thumbs.first();
      await expect.poll(async () => {
        const count = await thumbs.count();
        for (let i = 0; i < count; i++) {
          if ((await thumbRenderId(thumbs.nth(i))) === id) {
            found = thumbs.nth(i);
            return true;
          }
        }
        return false;
      }, { timeout: 20_000 }).toBe(true);
      return found;
    }

    await openDesign(firstId);
    await closeDesigns();
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(firstId);
    await clickColourAndSave(page, firstColour);
    await expectSettledHeroColour(page, colourSlug(firstColour), firstId);

    await openDesign(secondId);
    await closeDesigns();
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(secondId);
    await clickColourAndSave(page, secondColour!);
    await expectSettledHeroColour(page, colourSlug(secondColour!), secondId);

    const selectionIds: string[] = [];
    const onSelection = (request: { method: () => string; url: () => string; postDataJSON: () => unknown }) => {
      if (request.method() !== "POST" || !request.url().includes("/my-pet/selection")) return;
      const body = request.postDataJSON() as { renderId?: string };
      if (body?.renderId) selectionIds.push(String(body.renderId));
    };
    page.on("request", onSelection);
    await clickColour(page, thirdColour!);
    await expect.poll(() => selectionIds.length, { timeout: 20_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    page.off("request", onSelection);
    expect(selectionIds.every((id) => id === secondId), `selection saved ${selectionIds.join(",")}`).toBe(true);

    const untouched = await designThumb(firstId);
    await expect(untouched.locator(".appai-my-pet-designs__pair")).toContainText(new RegExp(firstColour, "i"));
    await expect.poll(async () => {
      const src = await untouched.locator("img").first().evaluate((img) => {
        const el = img as HTMLImageElement;
        return el.currentSrc || el.getAttribute("src") || "";
      });
      return sameColourKey(colourKey(src), colourSlug(firstColour));
    }, { timeout: 20_000 }).toBe(true);

    await untouched.click({ force: true });
    await expectSettledHeroColour(page, colourSlug(firstColour), firstId);
    expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(firstColour))).toBe(true);
    expect((await colourLabel(page)).toLowerCase()).toContain(firstColour.toLowerCase());

    await page.getByRole("button", { name: "Buy the original design instead" }).click();
    await expect.poll(async () => {
      const state = await heroState(page);
      if (!state || state.spinner || !state.complete || state.preview) return "";
      if (renderIdFromSrc(state.src)) return "";
      const named = (await colourOptionNames(page)).find((name) => altNamesColour(state.alt, name));
      return named ? colourSlug(named) : "";
    }, { timeout: 20_000 }).not.toBe("");
    const catalogue = await heroState(page);
    const catalogueName = (await colourOptionNames(page)).find((name) => altNamesColour(catalogue?.alt || "", name)) || "";
    expect(catalogueName, `catalogue alt names a colour: ${catalogue?.alt}`).not.toBe("");
    expect(renderIdFromSrc(catalogue?.src || "")).toBe("");
    expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(catalogueName))).toBe(true);
    expect((await colourLabel(page)).toLowerCase()).toContain(catalogueName.toLowerCase());
  });

  test("revert keeps the saved thumbnail colour and restores the catalogue colour both times", async ({ page }) => {
    test.setTimeout(360_000);
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const thumbs = page.locator(".appai-my-pet-designs__thumb");
    await expect(thumbs.first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => thumbRenderId(thumbs.first()), { timeout: 45_000 }).not.toBe("");
    const designId = await thumbRenderId(thumbs.first());

    const names = await colourOptionNames(page);

    async function closeDesigns() {
      const done = page.getByRole("button", { name: "Done" });
      if (await done.isVisible().catch(() => false)) await done.click();
    }

    async function designThumb() {
      const panel = page.locator(".appai-my-pet-designs-backdrop");
      if (!(await panel.isVisible().catch(() => false))) {
        await page.getByRole("button", { name: /Your designs/ }).click();
      }
      let found = thumbs.first();
      await expect.poll(async () => {
        const count = await thumbs.count();
        for (let i = 0; i < count; i++) {
          if ((await thumbRenderId(thumbs.nth(i))) === designId) {
            found = thumbs.nth(i);
            return true;
          }
        }
        return false;
      }, { timeout: 20_000 }).toBe(true);
      return found;
    }

    async function expectCatalogue(name: string) {
      await expect.poll(async () => {
        const state = await heroState(page);
        if (!state || state.spinner || !state.complete || state.preview) return "";
        if (renderIdFromSrc(state.src)) return "";
        if (!altNamesColour(state.alt, name)) return "";
        if (!sameColourKey(colourSlug(await checkedColour(page)), colourSlug(name))) return "";
        if (!(await colourLabel(page)).toLowerCase().includes(name.toLowerCase())) return "";
        return name;
      }, { timeout: 20_000 }).toBe(name);
    }

    await closeDesigns();
    await page.getByRole("button", { name: "Buy the original design instead" }).click();
    await expect.poll(async () => {
      const state = await heroState(page);
      return !!(state && state.complete && !state.spinner && !state.preview && !renderIdFromSrc(state.src));
    }, { timeout: 20_000 }).toBe(true);
    const catalogueColour = await checkedColour(page);
    expect(catalogueColour, "catalogue colour").not.toBe("");
    const savedColour = names.find((name) => !sameColourKey(colourSlug(name), colourSlug(catalogueColour)));
    expect(savedColour, "product has two colours").toBeTruthy();
    await expectCatalogue(catalogueColour);

    const thumb = await designThumb();
    await thumb.click({ force: true });
    await closeDesigns();
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(designId);
    await clickColourAndSave(page, savedColour!);
    await expectSettledHeroColour(page, colourSlug(savedColour!), designId);

    await page.getByRole("button", { name: "Buy the original design instead" }).click();
    await expectCatalogue(catalogueColour);
    const afterRevert = await designThumb();
    await expect(afterRevert).toHaveAttribute("aria-pressed", "false");
    await expect(afterRevert.locator(".appai-my-pet-designs__pair")).toContainText(new RegExp(savedColour!, "i"));
    await expect.poll(async () => {
      const src = await afterRevert.locator("img").first().evaluate((img) => {
        const el = img as HTMLImageElement;
        return el.currentSrc || el.getAttribute("src") || "";
      });
      return sameColourKey(colourKey(src), colourSlug(savedColour!));
    }, { timeout: 20_000 }).toBe(true);

    await afterRevert.click({ force: true });
    await expectSettledHeroColour(page, colourSlug(savedColour!), designId);
    expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(savedColour!))).toBe(true);
    expect((await colourLabel(page)).toLowerCase()).toContain(savedColour!.toLowerCase());
    await page.getByRole("button", { name: "Buy the original design instead" }).click();
    await expectCatalogue(catalogueColour);
  });

  test("hovering a saved design previews that design's colour without moving the swatch", async ({ page }) => {
    test.setTimeout(240_000);
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const thumbs = page.locator(".appai-my-pet-designs__thumb");
    await expect(thumbs).toHaveCount(2, { timeout: 15_000 });
    await expect.poll(() => thumbRenderId(thumbs.nth(0)), { timeout: 45_000 }).not.toBe("");
    await expect.poll(() => thumbRenderId(thumbs.nth(1)), { timeout: 45_000 }).not.toBe("");
    const firstId = await thumbRenderId(thumbs.nth(0));
    const secondId = await thumbRenderId(thumbs.nth(1));

    const names = await colourOptionNames(page);
    const openColour = names.find((name) => /natural/i.test(name)) || names[0];
    const hoverColour = names.find((name) => !sameColourKey(colourSlug(name), colourSlug(openColour))) || "";
    expect(hoverColour, "product has two colours").not.toBe("");

    async function closeDesigns() {
      const done = page.getByRole("button", { name: "Done" });
      if (await done.isVisible().catch(() => false)) await done.click();
    }

    async function openDesign(id: string) {
      const panel = page.locator(".appai-my-pet-designs-backdrop");
      if (!(await panel.isVisible().catch(() => false))) {
        await page.getByRole("button", { name: /Your designs/ }).click();
      }
      let found = thumbs.first();
      await expect.poll(async () => {
        const count = await thumbs.count();
        for (let i = 0; i < count; i++) {
          if ((await thumbRenderId(thumbs.nth(i))) === id) {
            found = thumbs.nth(i);
            return true;
          }
        }
        return false;
      }, { timeout: 20_000 }).toBe(true);
      await found.click({ force: true });
      return found;
    }

    await openDesign(firstId);
    await closeDesigns();
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(firstId);
    await clickColourAndSave(page, hoverColour);
    await expectSettledHeroColour(page, colourSlug(hoverColour), firstId);

    await openDesign(secondId);
    await closeDesigns();
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(secondId);
    await clickColourAndSave(page, openColour);
    await expectSettledHeroColour(page, colourSlug(openColour), secondId);

    await page.getByRole("button", { name: /Your designs/ }).click();
    let hoverThumb = thumbs.nth(0);
    for (let i = 0; i < await thumbs.count(); i++) {
      if ((await thumbRenderId(thumbs.nth(i))) === firstId) hoverThumb = thumbs.nth(i);
    }
    await expect(hoverThumb.locator(".appai-my-pet-designs__pair")).toContainText(new RegExp(hoverColour, "i"));
    const swatchBefore = await checkedColour(page);
    const labelBefore = await colourLabel(page);
    expect(sameColourKey(colourSlug(swatchBefore), colourSlug(openColour))).toBe(true);

    await hoverThumb.hover();
    const wanted = colourSlug(hoverColour);
    let appeared = "";
    const appearUntil = Date.now() + 8_000;
    while (Date.now() < appearUntil) {
      const state = await heroState(page);
      const key = state && state.complete && !state.spinner ? colourKey(state.src) : "";
      if (key && sameColourKey(key, wanted) && renderIdFromSrc(state.src) === firstId) {
        appeared = key;
        break;
      }
      await page.waitForTimeout(100);
    }
    expect(appeared, "hover never painted the saved design's colour").not.toBe("");
    const holdUntil = Date.now() + 1_600;
    while (Date.now() < holdUntil) {
      const state = await heroState(page);
      const key = state && state.complete && !state.spinner ? colourKey(state.src) : "";
      expect(sameColourKey(key, wanted), `hover preview dropped to ${key || "empty"}`).toBe(true);
      expect(renderIdFromSrc(state?.src || "")).toBe(firstId);
      expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(openColour))).toBe(true);
      expect((await colourLabel(page)).toLowerCase()).toContain(openColour.toLowerCase());
      await page.waitForTimeout(200);
    }

    await page.mouse.move(8, 8);
    await expect.poll(() => settledHeroRenderId(page), { timeout: 15_000 }).toBe(secondId);
    await expect.poll(() => settledHeroColourKey(page), { timeout: 15_000 }).toBe(colourSlug(openColour));
    expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(swatchBefore))).toBe(true);
    expect(await colourLabel(page)).toBe(labelBefore);
  });

  test("a saved design paints the hero in that design's colour", async ({ page }) => {
    const savedColours = await rememberRenderColours(page);
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const other = page.locator('.appai-my-pet-designs__thumb[aria-pressed="false"]').first();
    await expect(other).toBeVisible({ timeout: 5_000 });
    await expect.poll(() => thumbRenderId(other), { timeout: 45_000 }).not.toBe("");
    const thumbId = await thumbRenderId(other);
    const savedName = savedColours.get(thumbId) || "";
    expect(savedName, "saved design has a colour").not.toBe("");
    await page.keyboard.press("Escape");
    const away = await clickOtherColour(page, [savedName]);
    await expectSettledHeroColour(page, colourSlug(away));
    expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(away))).toBe(true);
    await page.getByRole("button", { name: /Your designs/ }).click();
    await other.click({ force: true });
    await expectSettledHeroColour(page, colourSlug(savedName), thumbId);
    expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(savedName))).toBe(true);
  });

  test("choosing a colour on a saved design updates the hero to that colour", async ({ page }) => {
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const other = page.locator('.appai-my-pet-designs__thumb[aria-pressed="false"]').first();
    await expect(other).toBeVisible({ timeout: 5_000 });
    await expect.poll(() => thumbRenderId(other), { timeout: 45_000 }).not.toBe("");
    const thumbId = await thumbRenderId(other);
    const before = await checkedColour(page);
    await other.click({ force: true });
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(thumbId);
    const next = (await colourOptionNames(page)).find((name) => !sameColourKey(colourSlug(name), colourSlug(before)));
    expect(next, "a second colour exists").toBeTruthy();
    await clickColour(page, next!);
    await expectSettledHeroColour(page, colourSlug(next!), thumbId);
    expect(sameColourKey(colourSlug(await checkedColour(page)), colourSlug(next!))).toBe(true);
  });

  test("add to cart resolves the colour shown on the hero", async ({ page }) => {
    const savedColours = await rememberRenderColours(page);
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const other = page.locator('.appai-my-pet-designs__thumb[aria-pressed="false"]').first();
    await expect(other).toBeVisible({ timeout: 5_000 });
    await expect.poll(() => thumbRenderId(other), { timeout: 45_000 }).not.toBe("");
    const thumbId = await thumbRenderId(other);
    const savedName = savedColours.get(thumbId) || "";
    expect(savedName, "saved design has a colour").not.toBe("");
    await page.keyboard.press("Escape");
    const awayFromSaved = await clickOtherColour(page, [savedName]);
    await expectSettledHeroColour(page, colourSlug(awayFromSaved));
    await page.getByRole("button", { name: /Your designs/ }).click();
    await other.click({ force: true });
    await expectSettledHeroColour(page, colourSlug(savedName), thumbId);

    const size = page.locator("[data-bmp-size-fieldset] input[type='radio']").first();
    await expect(size).toBeAttached();
    await size.locator("xpath=ancestor::label[1]").click();
    await expectSettledHeroColour(page, colourSlug(savedName), thumbId);

    let posted = "";
    await page.route("**/my-pet/resolve-variant**", async (route) => {
      try {
        const body = route.request().postDataJSON() as { colorName?: string };
        if (body?.colorName) posted = body.colorName;
      } catch {
        posted = posted;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: false, code: "test-hold" }),
      });
    });
    await page.evaluate(() => {
      const drop = (storage: Storage) => {
        const keys: string[] = [];
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i) || "";
          if (key.indexOf("appai_my_pet_shadow_v1:") === 0) keys.push(key);
        }
        keys.forEach((key) => storage.removeItem(key));
      };
      drop(window.localStorage);
      drop(window.sessionStorage);
    });
    await page.locator("product-form-component").getByRole("button", { name: "Add to cart" }).first().click();
    await expect.poll(() => posted, { timeout: 20_000 }).not.toBe("");
    const heroKey = await settledHeroColourKey(page);
    expect(sameColourKey(colourSlug(posted), colourSlug(savedName))).toBe(true);
    expect(sameColourKey(heroKey, colourSlug(savedName))).toBe(true);
    expect(sameColourKey(colourSlug(posted), heroKey)).toBe(true);
  });

  test("leaving for the collection and browser back/forward keep the design", async ({ page }) => {
    await openStore(page, SOCKS);
    const first = await waitForSavedDesign(page);
    const id = renderIdFromSrc(first.src);
    await openStore(page, "/collections/all");
    await page.goBack();
    const returned = await waitForSavedDesign(page);
    expect(renderIdFromSrc(returned.src)).toBe(id);
    await page.goForward();
    await expect(page).toHaveURL(/\/collections\/all/);
    await page.goBack();
    const again = await waitForSavedDesign(page);
    expect(again.preview).toBe(true);
    expect(renderIdFromSrc(again.src)).toBe(id);

    await openStore(page, "/collections/all?page=2");
    await page.locator('product-card.size-style a.product-card__link[href*="nice-socks-take-them-off-softstyle-tee-softstyle"]').first().click({ force: true });
    const fromCollection = await waitForSavedDesign(page);
    expect(renderIdFromSrc(fromCollection.src)).toBe(id);
  });

  test("desktop does not zoom; touch double-tap opens one fit image", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    const previous = await ensureWhiteThen(page, "Sport Grey");
    await expectColourLeftPrevious(page, previous);
    const gallery = await heroState(page);

    const cursor = await page.evaluate(() => {
      const button = document.querySelector(".product-media-container__zoom-button");
      const frame = document.querySelector(".product-media-container--zoomable");
      return {
        button: button ? getComputedStyle(button).display : "absent",
        frame: frame ? getComputedStyle(frame).cursor : "",
      };
    });
    expect(cursor.button === "none" || cursor.button === "absent").toBe(true);
    expect(cursor.frame).not.toBe("zoom-in");

    await clickVisibleHero(page);
    await page.waitForTimeout(400);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await doubleTapVisibleHero(page);
    await page.waitForTimeout(400);
    await expect(page.locator("dialog[open]")).toHaveCount(0);

    await emulateTouch(page);
    await expect
      .poll(async () => {
        const state = await heroState(page);
        if (!state?.complete || state.spinner || !state.preview) return "";
        if (renderIdFromSrc(state.src) !== renderIdFromSrc(gallery.src)) return "";
        return colourKey(state.src);
      }, { timeout: 20_000 })
      .toBe(colourKey(gallery.src));
    const onScreen = await heroState(page);

    await clickVisibleHero(page);
    await page.waitForTimeout(600);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await doubleTapVisibleHero(page);
    await expect(page.locator("dialog[open]")).toBeVisible();

    await expect.poll(async () => (await fitZoomState(page))?.width || 0, { timeout: 10_000 }).toBeGreaterThan(80);
    const zoomed = await fitZoomState(page);
    expect(zoomed, "fit zoom image").not.toBeNull();
    expect(renderIdFromSrc(zoomed!.src)).toBe(renderIdFromSrc(onScreen.src));
    expect(colourKey(zoomed!.src)).toBe(colourKey(onScreen.src));
    expect(zoomed!.alt).toBe(onScreen.alt);
    expect(zoomed!.width).toBeLessThanOrEqual(zoomed!.vw + 1);
    expect(zoomed!.height).toBeLessThanOrEqual(zoomed!.vh + 1);
    expect(zoomed!.width).toBeGreaterThan(80);
    expect(zoomed!.thumbsHidden).toBe(true);
    expect(zoomed!.stripHidden).toBe(true);
    await expect(page.locator("dialog[open] img:visible")).toHaveCount(1);

    await page.locator('dialog[open] button[aria-label="Close"]').click();
    await expect(page.locator("dialog[open]")).toHaveCount(0, { timeout: 5_000 });
    expect((await heroState(page)).preview).toBe(true);

    await doubleTapVisibleHero(page);
    await expect(page.locator("dialog[open]")).toBeVisible();
    await page.locator("dialog[open] img.appai-fit-zoom__img").click();
    await expect(page.locator("dialog[open]")).toBeVisible();
    const outside = await page.evaluate(() => {
      const dialog = document.querySelector("dialog[open]");
      const img = document.querySelector("dialog[open] img.appai-fit-zoom__img");
      if (!(dialog instanceof HTMLElement) || !(img instanceof HTMLElement)) return null;
      const box = dialog.getBoundingClientRect();
      const image = img.getBoundingClientRect();
      const above = image.top - box.top;
      if (above > 24) return { x: 12, y: Math.min(above - 8, 80) };
      const below = box.bottom - image.bottom;
      if (below > 24) return { x: 12, y: box.height - Math.min(below - 8, 40) };
      return { x: 12, y: 12 };
    });
    expect(outside, "letterbox to tap").not.toBeNull();
    await page.locator("dialog[open]").click({ position: outside! });
    await expect(page.locator("dialog[open]")).toHaveCount(0, { timeout: 5_000 });

    await doubleTapVisibleHero(page);
    await expect(page.locator("dialog[open]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0, { timeout: 5_000 });
    await page.waitForTimeout(700);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  });

  test("mobile sticky bar appears after the main button scrolls away", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      const button = document.querySelector(
        'product-form-component [ref="addToCartButton"], product-form-component .add-to-cart-button',
      );
      const block = button?.closest(".buy-buttons-block") || button;
      if (!(block instanceof HTMLElement)) return;
      const y = block.getBoundingClientRect().bottom + window.scrollY + 40;
      window.scrollTo(0, y);
      const wrapper = document.querySelector(".page-wrapper");
      if (wrapper instanceof HTMLElement && getComputedStyle(wrapper).overflowY !== "visible") {
        wrapper.scrollTop = y;
      }
    });
    await expect.poll(async () => page.evaluate(() => {
      const bar = document.querySelector(".sticky-add-to-cart__bar");
      if (!(bar instanceof HTMLElement)) return "missing";
      const box = bar.getBoundingClientRect();
      const style = getComputedStyle(bar);
      if (bar.getAttribute("data-stuck") !== "true") return "unstuck";
      if (style.display === "none" || Number(style.opacity) === 0) return "hidden";
      if (box.top > window.innerHeight || box.bottom > window.innerHeight + 2) return "offscreen";
      if (box.height < 40 || box.width < 200) return "small";
      const host = document.querySelector(".page-wrapper");
      const padTarget = host instanceof HTMLElement && getComputedStyle(host).overflowY !== "visible"
        ? host
        : document.body;
      const pad = parseFloat(getComputedStyle(padTarget).paddingBottom) || 0;
      if (pad + 1 < box.height) return "nopad";
      const label = document.querySelector(".sticky-add-to-cart__variant")?.textContent || "";
      if (/\b(S|M|L|XL|2XL|3XL)\b/.test(label)) return "size";
      return "ok";
    }), { timeout: 8_000 }).toBe("ok");
  });

  test("no size is labelled, the sticky bar has none, and Add to cart asks for one", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await expect(sizeRadios(page)).toHaveCount(0);
    const sticky = page.locator(".sticky-add-to-cart__variant").first();
    await expect(sticky).toBeAttached();
    await expect(sticky).not.toHaveText(SIZE_LABEL);
    const add = page.locator("product-form-component").getByRole("button", { name: "Add to cart" }).first();
    await add.click();
    await expect(page.getByText(/select a size/i).first()).toBeVisible();
    await expect(sizeRadios(page)).toHaveCount(0);
  });

  test("Home, a swatch, a thumbnail, and Add to cart each respond to one click", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    const before = page.url();
    await page.getByRole("link", { name: "Home" }).first().click();
    await page.waitForTimeout(600);
    const left = !page.url().startsWith(before) || (await page.locator('[data-action="leave-anyway"], .appai-my-pet-modal').count()) > 0;
    expect(left).toBe(true);

    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await clickColour(page, "Sport Grey");
    expect(await checkedColour(page)).toBe("Sport Grey");

    await openStore(page, LETTING);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: /Your designs/ }).click();
    const other = page.locator('.appai-my-pet-designs__thumb[aria-pressed="false"]').first();
    await expect(other).toBeVisible({ timeout: 5_000 });
    await expect.poll(() => thumbRenderId(other), { timeout: 45_000 }).not.toBe("");
    const nextId = await thumbRenderId(other);
    const beforeId = await settledHeroRenderId(page);
    expect(nextId).not.toBe(beforeId);
    await other.click({ force: true });
    await expect.poll(() => settledHeroRenderId(page), { timeout: 45_000 }).toBe(nextId);

    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await page.locator("product-form-component").getByRole("button", { name: "Add to cart" }).first().click();
    await expect(page.getByText(/select a size/i).first()).toBeVisible();
  });

  test("the progress bar keeps moving past the usual finish", async ({ page }) => {
    await stubCapAllowsAnother(page);
    await page.route("**/my-pet/upload-photo**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, photoId: "photo-progress" }),
    }));
    await page.route("**/my-pet/generate**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, pending: true, jobId: "33333333-3333-4333-8333-333333333333" }),
    }));
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    const curve = await page.evaluate(() => {
      const fn = (window as unknown as { __appaiMyPetProgressPct?: (ms: number) => number }).__appaiMyPetProgressPct;
      const copy = (window as unknown as { __appaiMyPetProgressCopy?: (ms: number) => string }).__appaiMyPetProgressCopy;
      const marks = (window as unknown as { __appaiMyPetProgressMarks?: { p50: number; p90: number } }).__appaiMyPetProgressMarks;
      if (!fn || !copy || !marks) return null;
      return {
        early: fn(3000),
        mid: fn(9000),
        atP90: fn(marks.p90),
        later: fn(marks.p90 + 20000),
        muchLater: fn(marks.p90 + 90000),
        copyAtP90: copy(marks.p90),
        copyEarly: copy(4000),
      };
    });
    expect(curve, "progress curve is on the page").not.toBeNull();
    expect(curve!.mid).toBeGreaterThan(curve!.early);
    expect(curve!.later).toBeGreaterThan(curve!.atP90);
    expect(curve!.muchLater).toBeGreaterThan(curve!.later);
    expect(curve!.muchLater).toBeLessThan(96);
    expect(curve!.copyEarly).toMatch(/Drawing your pet/);
    expect(curve!.copyAtP90).toMatch(/perfecting the details/);
    expect(curve!.copyAtP90.toLowerCase()).not.toMatch(/usual|error|fail/);

    await page.getByRole("button", { name: "Try another photo" }).click();
    await page.locator("#appai-my-pet-file-input").setInputFiles({
      name: "pet.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect(page.locator(".appai-progress > span")).toBeAttached();
    const first = await page.locator(".appai-progress > span").evaluate((el) => parseFloat((el as HTMLElement).style.width));
    await page.waitForTimeout(1200);
    const second = await page.locator(".appai-progress > span").evaluate((el) => parseFloat((el as HTMLElement).style.width));
    expect(second).toBeGreaterThan(first);
    expect(second).toBeLessThan(100);
    await expect(page.getByText(/taking longer than usual/i)).toHaveCount(0);
    await expect(page.locator(".appai-progress-reassurance")).toHaveText("Hang tight — this usually takes about 30–40 seconds.");
    await expect(page.locator(".appai-progress-copy")).toHaveText(/Drawing your pet/);
  });

  test("the time reassurance shows at the start and yields once the run goes long", async ({ page }) => {
    await stubCapAllowsAnother(page);
    await page.route("**/my-pet/upload-photo**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, photoId: "photo-reassurance" }),
    }));
    await page.route("**/my-pet/generate**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, pending: true, jobId: "44444444-4444-4444-8444-444444444444" }),
    }));
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    const words = await page.evaluate(() => {
      const line = (window as unknown as { __appaiMyPetProgressReassurance?: (ms: number) => string }).__appaiMyPetProgressReassurance;
      const marks = (window as unknown as { __appaiMyPetProgressMarks?: { estimate: number } }).__appaiMyPetProgressMarks;
      if (!line || !marks) return null;
      return { start: line(0), justUnder: line(marks.estimate - 1), past: line(marks.estimate) };
    });
    expect(words, "reassurance helper is on the page").not.toBeNull();
    expect(words!.start).toBe("Hang tight — this usually takes about 30–40 seconds.");
    expect(words!.justUnder).toBe(words!.start);
    expect(words!.past).toBe("Almost there, perfecting the details…");
    expect(words!.past).not.toMatch(/30|40|second/i);

    await page.getByRole("button", { name: "Try another photo" }).click();
    await page.locator("#appai-my-pet-file-input").setInputFiles({
      name: "pet.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    const reassurance = page.locator(".appai-progress-reassurance");
    const stage = page.locator(".appai-progress-copy");
    await expect(reassurance).toHaveText("Hang tight — this usually takes about 30–40 seconds.");
    await expect(stage).toHaveText(/Drawing your pet/);
    await page.evaluate(() => {
      const now = Date.now();
      Date.now = () => now + 41000;
    });
    await expect(reassurance).toHaveText("Almost there, perfecting the details…");
    await expect(reassurance).not.toHaveText(/30|second/i);
    await expect(stage).toHaveText(/Adding the final touches/);
    await expect(stage).not.toHaveText(/30|second/i);
  });

  test("the wake lock is held during generation and released when it finishes", async ({ page }) => {
    await page.addInitScript(() => {
      const log: { requests: number; releases: number; onRelease: (() => void) | null } = {
        requests: 0,
        releases: 0,
        onRelease: null,
      };
      const lock = {
        request: async () => {
          log.requests += 1;
          return {
            addEventListener(type: string, fn: () => void) {
              if (type === "release") log.onRelease = fn;
            },
            release: async () => {
              log.releases += 1;
              log.onRelease?.();
              log.onRelease = null;
            },
          };
        },
      };
      try {
        Object.defineProperty(navigator, "wakeLock", { configurable: true, get: () => lock });
      } catch (e) {
        (navigator as unknown as { wakeLock: typeof lock }).wakeLock = lock;
      }
      (window as unknown as { __appaiWakeLog: typeof log }).__appaiWakeLog = log;
    });
    let finish = false;
    await stubCapAllowsAnother(page);
    await page.route("**/my-pet/upload-photo**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, photoId: "photo-wake" }),
    }));
    await page.route("**/my-pet/generate**", async (route) => {
      const url = route.request().url();
      if (url.includes("generate-status")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(finish ? DONE_DESIGN : { ok: true, pending: true, jobId: DONE_DESIGN.jobId }),
        });
        return;
      }
      const body = route.request().postDataJSON() as { runId?: string };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, pending: true, jobId: body.runId }),
      });
    });
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: "Try another photo" }).click();
    await page.locator("#appai-my-pet-file-input").setInputFiles({
      name: "pet.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __appaiWakeLog: { requests: number } }).__appaiWakeLog.requests)).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __appaiWakeLog: { onRelease: (() => void) | null } }).__appaiWakeLog.onRelease)).toBe("function");
    const held = await page.evaluate(() => (window as unknown as { __appaiWakeLog: { requests: number } }).__appaiWakeLog.requests);
    await page.evaluate(() => {
      const log = (window as unknown as { __appaiWakeLog: { onRelease: (() => void) | null } }).__appaiWakeLog;
      log.onRelease?.();
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __appaiWakeLog: { requests: number } }).__appaiWakeLog.requests)).toBeGreaterThan(held);
    finish = true;
    await expect(page.locator(".appai-progress")).toBeHidden({ timeout: 20_000 });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __appaiWakeLog: { releases: number } }).__appaiWakeLog.releases)).toBeGreaterThan(0);
  });

  test("hiding the page for 40 seconds resumes the same design and does not spend another credit", async ({ page }) => {
    let generatePosts = 0;
    let revealed = false;
    let jobId = "";
    await stubCapAllowsAnother(page);
    await page.route("**/my-pet/upload-photo**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, photoId: "photo-lock" }),
    }));
    await page.route("**/my-pet/generate**", async (route) => {
      const url = route.request().url();
      if (url.includes("generate-status")) {
        if (!revealed) {
          await route.abort("failed");
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ...DONE_DESIGN, jobId: jobId || DONE_DESIGN.jobId }),
        });
        return;
      }
      if (route.request().method() === "POST") {
        generatePosts += 1;
        const body = route.request().postDataJSON() as { runId?: string };
        jobId = String(body.runId || "");
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, pending: true, jobId }),
        });
        return;
      }
      await route.continue();
    });
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await page.getByRole("button", { name: "Try another photo" }).click();
    await page.locator("#appai-my-pet-file-input").setInputFiles({
      name: "pet.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect(page.locator(".appai-progress")).toBeVisible();
    await expect.poll(() => generatePosts).toBe(1);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(40_000);
    revealed = true;
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect(page.locator(".appai-progress")).toBeHidden({ timeout: 20_000 });
    expect(generatePosts).toBe(1);
    await expect(page.getByText("Load failed")).toHaveCount(0);
    const pending = await page.evaluate(() => {
      const keys = Object.keys(localStorage).filter((key) => key.indexOf("appai_my_pet_pending_v1:") === 0);
      return keys.length;
    });
    expect(pending).toBe(0);
  });

  test("the sticky bar hides when the main button scrolls back into view", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      const button = document.querySelector(
        'product-form-component [ref="addToCartButton"], product-form-component .add-to-cart-button',
      );
      const block = button?.closest(".buy-buttons-block") || button;
      if (!(block instanceof HTMLElement)) return;
      const y = block.getBoundingClientRect().bottom + window.scrollY + 40;
      window.scrollTo(0, y);
      const wrapper = document.querySelector(".page-wrapper");
      if (wrapper instanceof HTMLElement && getComputedStyle(wrapper).overflowY !== "visible") {
        wrapper.scrollTop = y;
      }
    });
    await expect.poll(async () => page.locator(".sticky-add-to-cart__bar").getAttribute("data-stuck"), { timeout: 8_000 }).toBe("true");
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const wrapper = document.querySelector(".page-wrapper");
      if (wrapper instanceof HTMLElement) wrapper.scrollTop = 0;
    });
    await expect.poll(async () => page.locator(".sticky-add-to-cart__bar").getAttribute("data-stuck"), { timeout: 8_000 }).toBe("false");
  });

  test("the original-design link is present before and after a new design", async ({ page }) => {
    const revert = page.getByRole("button", { name: "Buy the original design instead" });
    const pressCopy = "Sign up to the Petposterous Press for 2 more custom designs. Exclusive deals and early access to new products included.";
    await openStore(page, LETTING);
    await expect(revert).toBeVisible();

    await page.route("**/my-pet/cap-status**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        allowed: false,
        perListingCount: 2,
        perListingLimit: 2,
        perListingRemaining: 0,
        emailBonusAvailable: true,
        emailBonusApplied: false,
        message: pressCopy,
      }),
    }));
    await openStore(page, LETTING);
    const press = page.locator("[data-appai-my-pet-press]");
    await expect(press).toBeVisible();
    await expect(press).toHaveText(pressCopy);
    await expect(revert).toBeVisible();
    const overflow = await page.locator(".appai-my-pet__caption").evaluate((el) => getComputedStyle(el).textOverflow);
    expect(overflow).not.toBe("ellipsis");

    await page.unroute("**/my-pet/cap-status**");
    await stubCapAllowsAnother(page);
    let finish = false;
    await page.route("**/my-pet/upload-photo**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, photoId: "photo-revert-link" }),
    }));
    await page.route("**/my-pet/generate**", async (route) => {
      const url = route.request().url();
      if (url.includes("generate-status")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(finish ? DONE_DESIGN : { ok: true, pending: true, jobId: DONE_DESIGN.jobId }),
        });
        return;
      }
      const body = route.request().postDataJSON() as { runId?: string };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, pending: true, jobId: body.runId || DONE_DESIGN.jobId }),
      });
    });
    await openStore(page, LETTING);
    await expect(revert).toBeVisible();
    await page.getByRole("button", { name: "Try another photo" }).click();
    await page.locator("#appai-my-pet-file-input").setInputFiles({
      name: "pet.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect(page.locator(".appai-progress")).toBeVisible();
    finish = true;
    await expect(page.locator(".appai-progress")).toBeHidden({ timeout: 20_000 });
    await expect(revert).toBeVisible();
  });

  test("only Buy the original design instead reverts the gallery", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    const previous = await ensureWhiteThen(page, "Sport Grey");
    await expectColourLeftPrevious(page, previous);
    expect((await heroState(page)).preview).toBe(true);

    await page.getByRole("button", { name: "Buy the original design instead" }).click();
    await expect
      .poll(async () => (await heroState(page)).preview)
      .toBe(false);
    const catalogue = await heroState(page);
    expect(renderIdFromSrc(catalogue.src)).toBe("");

    await clickColour(page, "White");
    await page.waitForTimeout(2_000);
    const afterColour = await heroState(page);
    expect(afterColour.preview, "a colour change reverted the design").toBe(false);
    expect(renderIdFromSrc(afterColour.src)).toBe("");
  });

  test("MyPetGenerated POST uses the shop CAPI config and never returns the token", async ({ page }) => {
    await openStore(page, SOCKS);
    const saved = await waitForSavedDesign(page);
    const renderId = renderIdFromSrc(saved.src);
    expect(renderId).toMatch(/^[0-9a-f-]{36}$/i);
    const productId = await page.locator(".appai-my-pet").getAttribute("data-product-id");
    expect(productId).toBeTruthy();
    const result = await page.evaluate(async ({ renderId, productId }) => {
      const deviceKey = window.localStorage.getItem("appai_my_pet_device_v1") || "";
      const eventId = crypto.randomUUID();
      const res = await fetch("/apps/appai/my-pet/generated-event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          renderId,
          shopifyProductId: productId,
          event_id: eventId,
          eventSourceUrl: window.location.href,
          deviceKey,
        }),
      });
      return { status: res.status, body: await res.json() };
    }, { renderId, productId });
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect([null, "shop_capi_missing_config", "shop_capi_disabled"]).toContain(result.body.skipped);
    expect(JSON.stringify(result.body)).not.toMatch(/access_token|EAA/);
  });
});

/**
 * Production Petposterous theme markup (themes/petposterous-live), not the
 * Pet Stage store. The gallery is the live theme's media-gallery / slideshow
 * / product-media structure, and the block is my-pet.liquid. The preview file
 * name is a bare render id, so it does not contain the colour.
 */
const FIXTURE_ORIGIN = "https://fixture.petposterous.test";
const CATALOGUE_SRC = `data:image/png;base64,${TINY_PNG.toString("base64")}`;
const PREVIEW_FILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.png";
const PREVIEW_FILE_2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeef.png";
const FIXTURE_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), "../extensions/theme-extension/assets/appai-my-pet.js");

function previewUrl(file: string) {
  return `${FIXTURE_ORIGIN}/renders/${file}`;
}

function colourRaceHtml() {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body>
  <div class="shopify-section" id="shopify-section-product" data-section-id="product">
    <media-gallery class="spacing-style sticky-content media-gallery--carousel" data-presentation="carousel">
      <slideshow-component class="product-media-gallery__slideshow--single-media slideshow--single-media" initial-slide="0" infinite style="--slideshow-timeline: --slide-0;">
        <slideshow-container ref="slideshowContainer">
          <slideshow-slides tabindex="-1" ref="scroller">
            <slideshow-slide ref="slides[]" aria-hidden="false" slide-id="111" style="--slideshow-timeline: --slide-0; --product-media-fit: cover;">
              <div class="product-media-container product-media-container--image">
                <div class="product-media" style="--ratio: 1" data-media-id="111">
                  <img class="product-media__image" alt="Blue" src="${CATALOGUE_SRC}" width="1200" height="1200" style="width:480px;height:480px;display:block" fetchpriority="high">
                </div>
              </div>
            </slideshow-slide>
          </slideshow-slides>
        </slideshow-container>
      </slideshow-component>
    </media-gallery>
    <variant-picker data-template-product-match="true">
      <fieldset class="variant-option--swatches" data-option-name="Color">
        <legend>Color <span class="variant-option__swatch-value">Blue</span></legend>
        <label><input type="radio" name="Color" value="Blue" checked> Blue</label>
        <label><input type="radio" name="Color" value="Green"> Green</label>
        <label><input type="radio" name="Color" value="Red"> Red</label>
      </fieldset>
      <fieldset data-option-name="Size">
        <legend>Size</legend>
        <label><input type="radio" name="Size" value="M" checked> M</label>
      </fieldset>
    </variant-picker>
    <form action="/cart/add" method="post">
      <input type="hidden" name="id" value="111">
      <button type="submit" name="add">Add to cart</button>
    </form>
    <div class="appai-my-pet" id="appai-my-pet-fixture" data-candidate-id="cand-1" data-product-id="9001" data-shop-domain="petposterous.myshopify.com" data-variants='[{"id":111,"option1":"Blue","option2":"M"},{"id":112,"option1":"Green","option2":"M"},{"id":113,"option1":"Red","option2":"M"}]' data-option-names="Color::Size" data-selected-variant="111" data-page-url="${FIXTURE_ORIGIN}/products/tee" data-preview-mode="inline">
      <button type="button" class="appai-my-pet__designs" data-appai-my-pet-designs hidden>Your designs</button>
      <button type="button" class="appai-my-pet__button" data-appai-my-pet-open>My Pet</button>
      <p class="appai-my-pet__plus" data-appai-my-pet-plus hidden></p>
      <div class="appai-my-pet__meta">
        <p class="appai-my-pet__caption" data-subtitle="See your pet on this design">See your pet on this design</p>
      </div>
    </div>
  </div>
  <script src="${FIXTURE_ORIGIN}/assets/appai-my-pet.js" defer></script>
</body>
</html>`;
}

function fixtureHtml() {
  const variants = JSON.stringify([{ id: 111, option1: "Black", option2: "M" }]).replace(/"/g, "&quot;");
  return `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body>
  <div class="shopify-section" id="shopify-section-product" data-section-id="product">
    <media-gallery class="spacing-style sticky-content media-gallery--carousel" data-presentation="carousel">
      <slideshow-component class="product-media-gallery__slideshow--single-media slideshow--single-media" initial-slide="0" infinite style="--slideshow-timeline: --slide-0;">
        <slideshow-container ref="slideshowContainer">
          <slideshow-slides tabindex="-1" ref="scroller">
            <slideshow-slide ref="slides[]" aria-hidden="false" slide-id="111" style="--slideshow-timeline: --slide-0; --product-media-fit: cover;">
              <div class="product-media-container product-media-container--image">
                <div class="product-media" style="--ratio: 1" data-media-id="111">
                  <img class="product-media__image" alt="Black" src="${CATALOGUE_SRC}" width="1200" height="1200" style="width:480px;height:480px;display:block" fetchpriority="high">
                </div>
              </div>
            </slideshow-slide>
          </slideshow-slides>
        </slideshow-container>
      </slideshow-component>
    </media-gallery>
    <form action="/cart/add" method="post">
      <input type="hidden" name="id" value="111">
      <button type="submit" name="add">Add to cart</button>
    </form>
    <div class="appai-my-pet" id="appai-my-pet-fixture" data-candidate-id="cand-1" data-product-id="9001" data-shop-domain="petposterous.myshopify.com" data-variants="${variants}" data-option-names="Color::Size" data-selected-variant="111" data-page-url="${FIXTURE_ORIGIN}/products/tee" data-preview-mode="inline">
      <button type="button" class="appai-my-pet__designs" data-appai-my-pet-designs hidden>Your designs</button>
      <button type="button" class="appai-my-pet__button" data-appai-my-pet-open>My Pet</button>
      <p class="appai-my-pet__plus" data-appai-my-pet-plus hidden></p>
      <div class="appai-my-pet__meta">
        <p class="appai-my-pet__caption" data-subtitle="See your pet on this design">See your pet on this design</p>
      </div>
    </div>
  </div>
  <script src="${FIXTURE_ORIGIN}/assets/appai-my-pet.js" defer></script>
</body>
</html>`;
}

function designBody(file: string, renderId: string) {
  return {
    ok: true,
    pending: false,
    jobId: "11111111-1111-4111-8111-111111111111",
    renderId,
    previewUrl: previewUrl(file),
    previewUrlsByColor: { Black: previewUrl(file) },
    colorName: "Black",
    colourNames: ["Black"],
  };
}

async function installFixture(page: Page, holdSecondGenerate: { gate: Promise<void> | null }) {
  let generates = 0;
  await page.addInitScript(() => {
    if (sessionStorage.getItem("appai-fixture-booted")) return;
    localStorage.clear();
    sessionStorage.setItem("appai-fixture-booted", "1");
  });
  await page.route(`${FIXTURE_ORIGIN}/products/tee`, (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: fixtureHtml(),
  }));
  await page.route(`${FIXTURE_ORIGIN}/assets/appai-my-pet.js`, (route) => route.fulfill({
    status: 200,
    contentType: "text/javascript",
    path: FIXTURE_JS,
  }));
  await page.route(`${FIXTURE_ORIGIN}/renders/**`, (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: TINY_PNG,
  }));
  await page.route("**/apps/appai/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/my-pet/upload-photo")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, photoId: "photo-fixture" }) });
      return;
    }
    if (url.includes("/my-pet/generate") && !url.includes("generate-status") && route.request().method() === "POST") {
      generates += 1;
      if (generates === 2 && holdSecondGenerate.gate) await holdSecondGenerate.gate;
      const file = generates === 1 ? PREVIEW_FILE : PREVIEW_FILE_2;
      const renderId = generates === 1
        ? "33333333-3333-4333-8333-333333333331"
        : "33333333-3333-4333-8333-333333333332";
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(designBody(file, renderId)) });
      return;
    }
    if (url.includes("/my-pet/cap-status")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          allowed: true,
          perListingCount: 1,
          perListingLimit: 3,
          perListingRemaining: 2,
          emailBonusAvailable: false,
          emailBonusApplied: false,
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, renders: [] }) });
  });
  await page.goto(`${FIXTURE_ORIGIN}/products/tee`);
  await expect(page.locator("[data-appai-my-pet-open]")).toBeVisible();
  return {
    generates: () => generates,
  };
}

async function generateOnFixture(page: Page) {
  await page.locator("[data-appai-my-pet-open]").click();
  await page.locator("#appai-my-pet-file-input").setInputFiles({
    name: "pet.png",
    mimeType: "image/png",
    buffer: TINY_PNG,
  });
}

async function expectSeparateRevertLink(page: Page) {
  const link = page.locator("[data-appai-my-pet-revert]");
  await expect(link).toBeVisible();
  await expect(link).toHaveText("Buy the original design instead");
  const inside = await link.evaluate((el) => !!(el.closest("[data-appai-my-pet-open]") || el.closest(".appai-my-pet__caption")));
  expect(inside).toBe(false);
  const besideButton = await link.evaluate((el) => !!el.previousElementSibling?.matches("[data-appai-my-pet-open]"));
  expect(besideButton).toBe(true);
}

test.describe("My Pet revert link on production theme markup", () => {
  test("a generated design whose file name omits the colour still shows the link, and a second generation still works", async ({ page }) => {
    await installFixture(page, { gate: null });
    await generateOnFixture(page);
    const button = page.locator("[data-appai-my-pet-open]");
    await expectSeparateRevertLink(page);
    await expect(button).toBeEnabled();
    await expect(button).toHaveText("Try another photo");

    await button.click();
    await page.locator("#appai-my-pet-file-input").setInputFiles({
      name: "pet.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect(page.locator(".appai-progress")).toBeHidden({ timeout: 20_000 });
    await expectSeparateRevertLink(page);
    await expect(button).toBeEnabled();
    await expect(button).toHaveText("Try another photo");

    await page.locator("[data-appai-my-pet-revert]").click();
    await expect(page.locator("[data-appai-my-pet-revert]")).toBeHidden();
    await expect(page.locator("img.product-media__image")).toHaveAttribute("src", CATALOGUE_SRC);
    await expect(button).toBeEnabled();
    await button.click();
    await expectSeparateRevertLink(page);
    await expect(button).toBeEnabled();
  });

  test("replacing the block still attaches the link to the live My Pet button", async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fixture = await installFixture(page, { gate });
    await generateOnFixture(page);
    await expectSeparateRevertLink(page);

    await page.locator("[data-appai-my-pet-open]").click();
    await expect(page.locator("#appai-my-pet-file-input")).toBeAttached();
    const upload = page.locator("#appai-my-pet-file-input").setInputFiles({
      name: "pet.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect.poll(() => fixture.generates()).toBe(2);
    await page.evaluate(() => {
      const current = document.querySelector(".appai-my-pet");
      if (!current) return;
      const fresh = current.cloneNode(true) as HTMLElement;
      fresh.querySelector("[data-appai-my-pet-revert]")?.remove();
      const open = fresh.querySelector("[data-appai-my-pet-open]");
      if (open) {
        open.textContent = "My Pet";
        open.removeAttribute("data-appai-my-pet-inline-active");
        open.removeAttribute("aria-disabled");
      }
      fresh.setAttribute("data-block-generation", "replaced");
      current.replaceWith(fresh);
    });
    release();
    await upload;
    const link = page.locator('[data-block-generation="replaced"] [data-appai-my-pet-revert]');
    await expect(link).toBeVisible();
    const inside = await link.evaluate((el) => !!(el.closest("[data-appai-my-pet-open]") || el.closest(".appai-my-pet__caption")));
    expect(inside).toBe(false);
    await link.click();
    await expect(link).toBeHidden();
    await expect(page.locator("img.product-media__image")).toHaveAttribute("src", CATALOGUE_SRC);
  });

  test("the first revert after a recolour keeps the swatch colour before the selection save finishes", async ({ page }) => {
    const catalogue = "Blue";
    const swatch = "Green";
    const renderId = "22222222-2222-4222-8222-222222222222";
    const jobId = "11111111-1111-4111-8111-111111111111";
    const fileFor = (name: string) => `${FIXTURE_ORIGIN}/renders/${renderId}-${colourSlug(name)}.png`;
    let published = false;
    let serverColour = catalogue;
    let selectionStarted = 0;
    let selectionDone = false;
    let releaseSelection = () => {};
    const selectionGate = new Promise<void>((resolve) => { releaseSelection = resolve; });

    await page.addInitScript(() => {
      if (sessionStorage.getItem("appai-fixture-booted")) return;
      localStorage.clear();
      sessionStorage.setItem("appai-fixture-booted", "1");
    });
    await page.route(`${FIXTURE_ORIGIN}/products/tee`, (route) => route.fulfill({
      status: 200,
      contentType: "text/html",
      body: colourRaceHtml(),
    }));
    await page.route(`${FIXTURE_ORIGIN}/assets/appai-my-pet.js`, (route) => route.fulfill({
      status: 200,
      contentType: "application/javascript",
      path: FIXTURE_JS,
    }));
    await page.route(`${FIXTURE_ORIGIN}/renders/**`, (route) => route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TINY_PNG,
    }));
    await page.route("**/my-pet/renders**", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        renders: published ? [{
          renderId,
          jobId,
          colorName: serverColour,
          createdAt: "2026-12-02T00:00:00.000Z",
          thumbnailUrl: fileFor(serverColour),
          heroUrl: fileFor(serverColour),
          previewUrl: fileFor(serverColour),
        }] : [],
      }),
    }));
    await page.route("**/my-pet/selection**", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
        return;
      }
      selectionStarted += 1;
      await selectionGate;
      selectionDone = true;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    await page.route("**/apps/appai/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/my-pet/renders") || url.includes("/my-pet/selection")) {
        await route.fallback();
        return;
      }
      if (url.includes("/my-pet/upload-photo")) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, photoId: "photo-colour-race" }) });
        return;
      }
      if (url.includes("/my-pet/generate") && !url.includes("generate-status") && route.request().method() === "POST") {
        published = true;
        const body = {
          ok: true,
          pending: false,
          jobId,
          renderId,
          previewUrl: fileFor(catalogue),
          previewUrlsByColor: { Blue: fileFor("Blue"), Green: fileFor("Green"), Red: fileFor("Red") },
          colorName: catalogue,
          colourNames: ["Blue", "Green", "Red"],
        };
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
        return;
      }
      if (url.includes("/my-pet/cap-status")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, allowed: true, perListingCount: 0, perListingLimit: 3, perListingRemaining: 3 }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });

    await page.goto(`${FIXTURE_ORIGIN}/products/tee`);
    await expect(page.locator('variant-picker input[value="Blue"]')).toBeChecked();
    await generateOnFixture(page);
    await expect(page.locator("[data-appai-my-pet-revert]")).toBeVisible();
    // The revert link is shown before the design transition finishes. The
    // swatch handler is installed when that transition ends.
    await expect.poll(async () => {
      const cover = await page.locator(".appai-my-pet-opening, .appai-my-pet-hero-wait").count();
      if (cover) return false;
      return page.locator("img.product-media__image").evaluate((el) => {
        const image = el as HTMLImageElement;
        return image.complete && image.naturalWidth > 0 && (image.currentSrc || image.getAttribute("src") || "").includes("22222222-2222-4222-8222-222222222222");
      });
    }).toBe(true);
    await page.waitForTimeout(500);
    await page.locator('variant-picker input[value="Green"]').click();
    await expect.poll(() => selectionStarted).toBeGreaterThan(0);
    expect(selectionDone).toBe(false);

    await page.locator("[data-appai-my-pet-revert]").click();
    await expect.poll(async () => page.locator('variant-picker input[name="Color"]:checked').inputValue()).toBe(catalogue);
    await expect(page.locator("img.product-media__image")).toHaveAttribute("src", CATALOGUE_SRC);
    expect(selectionDone).toBe(false);

    await page.locator("[data-appai-my-pet-designs]").click();
    const thumb = page.locator(".appai-my-pet-designs__thumb");
    await expect(thumb).toBeVisible();
    await expect(thumb).toHaveAttribute("aria-pressed", "false");
    await expect(thumb.locator(".appai-my-pet-designs__pair")).toContainText(new RegExp(swatch, "i"));
    await expect.poll(async () => {
      const src = await thumb.locator("img").first().evaluate((img) => {
        const el = img as HTMLImageElement;
        return el.currentSrc || el.getAttribute("src") || "";
      });
      return colourKey(src);
    }).toBe(colourSlug(swatch));
    expect(selectionDone).toBe(false);

    serverColour = swatch;
    releaseSelection();
    await expect.poll(() => selectionDone).toBe(true);
    await page.locator(".appai-my-pet-designs__done").click();
    await page.locator("[data-appai-my-pet-designs]").click();
    await expect(thumb).toHaveAttribute("aria-pressed", "false");
    await expect(thumb.locator(".appai-my-pet-designs__pair")).toContainText(new RegExp(swatch, "i"));
    await expect.poll(async () => {
      const src = await thumb.locator("img").first().evaluate((img) => {
        const el = img as HTMLImageElement;
        return el.currentSrc || el.getAttribute("src") || "";
      });
      return colourKey(src);
    }).toBe(colourSlug(swatch));
  });

  test("reloading the production markup puts the link on the new block", async ({ page }) => {
    await installFixture(page, { gate: null });
    await generateOnFixture(page);
    await expectSeparateRevertLink(page);
    await page.reload();
    await expectSeparateRevertLink(page);
    await expect(page.locator("[data-appai-my-pet-open]")).toHaveCount(1);
  });
});

/**
 * Throttled phone: Pixel 7, Slow 4G, 4x CPU. Two saved designs (Bay and
 * Chambray) on a 54-variant product whose data-variants attribute is the
 * size of the live Pet Stage tees. Full-size previews are ~1 MB and take
 * seconds to arrive; the picker rows must show their 256 px thumbnails
 * within 3 s and a row's chip must never be the other design's colour.
 *
 * CDP Network.emulateNetworkConditions does not slow route.fulfill bodies
 * (measured: a 2.4 MB fulfilled image loads in 56 ms under Slow 4G), so
 * bandwidth is simulated by holding each storage response for
 * latency + bytes / 1.6 Mbps. Emulation.setCPUThrottlingRate does apply.
 */
const STORAGE_ORIGIN = "https://fixture-storage.petposterous.test";
const SLOW4G_BYTES_PER_MS = ((1.6 * 1024 * 1024) / 8) / 1000;
const SLOW4G_LATENCY_MS = 150;
const MOBILE_COLOURS: Array<{ name: string; hex: string; rgb: [number, number, number] }> = [
  { name: "Bay", hex: "#5b7fa6", rgb: [91, 127, 166] },
  { name: "Chambray", hex: "#bbd0e6", rgb: [187, 208, 230] },
  { name: "Black", hex: "#1a1a1a", rgb: [26, 26, 26] },
  { name: "White", hex: "#f7f7f7", rgb: [247, 247, 247] },
  { name: "Sand", hex: "#d9c7a7", rgb: [217, 199, 167] },
  { name: "Forest", hex: "#1f4d3a", rgb: [31, 77, 58] },
];
const MOBILE_SIZES = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];
const DESIGN_A = "aaaa1111-0000-4000-8000-00000000000a";
const DESIGN_B = "bbbb2222-0000-4000-8000-00000000000b";

function crc32(buf: Buffer) {
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    let c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Solid-colour PNG stored uncompressed, so a 600 px square is ~1 MB like a real preview. */
function solidPng(size: number, rgb: [number, number, number]) {
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) {
    row[1 + x * 3] = rgb[0];
    row[2 + x * 3] = rgb[1];
    row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 0 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function mobileVariants() {
  const out: Array<Record<string, unknown>> = [];
  MOBILE_COLOURS.forEach((colour, c) => {
    const mediaId = 9000 + c;
    const src = `${FIXTURE_ORIGIN}/cdn/${colourSlug(colour.name)}.jpg`;
    MOBILE_SIZES.forEach((size, s) => {
      const id = 50000 + c * 10 + s;
      out.push({
        id,
        title: `${colour.name} / ${size}`,
        option1: colour.name,
        option2: size,
        option3: null,
        sku: `PS-TEE-${colourSlug(colour.name).toUpperCase()}-${size}`,
        requires_shipping: true,
        taxable: true,
        featured_image: {
          id: mediaId,
          product_id: 9001,
          position: c + 1,
          alt: colour.name,
          width: 2000,
          height: 2000,
          src,
          variant_ids: MOBILE_SIZES.map((_, k) => 50000 + c * 10 + k),
        },
        available: true,
        name: `Pet Stage Tee - ${colour.name} / ${size}`,
        public_title: `${colour.name} / ${size}`,
        options: [colour.name, size],
        price: 3400,
        weight: 180,
        compare_at_price: null,
        inventory_management: "shopify",
        barcode: "",
        featured_media: {
          alt: colour.name,
          id: mediaId,
          position: c + 1,
          preview_image: { aspect_ratio: 1, height: 2000, width: 2000, src },
        },
        requires_selling_plan: false,
        selling_plan_allocations: [],
        quantity_rule: { min: 1, max: null, increment: 1 },
      });
    });
  });
  return out;
}

function mobileFixtureHtml() {
  const variants = JSON.stringify(mobileVariants()).replace(/&/g, "&amp;").replace(/'/g, "&#39;");
  const slides = MOBILE_COLOURS.map((colour, c) => `
            <slideshow-slide ref="slides[]" aria-hidden="${c === 0 ? "false" : "true"}" slide-id="${9000 + c}" style="--product-media-fit: cover;">
              <div class="product-media-container product-media-container--image">
                <div class="product-media" style="--ratio: 1" data-media-id="${9000 + c}">
                  <img class="product-media__image" alt="${colour.name}" src="${FIXTURE_ORIGIN}/cdn/${colourSlug(colour.name)}.jpg" width="1200" height="1200" style="width:380px;height:380px;display:block">
                </div>
              </div>
            </slideshow-slide>`).join("");
  const thumbs = MOBILE_COLOURS.map((colour, c) => `
          <button type="button" class="slideshow-controls__thumbnail" aria-controls="slide-${9000 + c}" aria-current="${c === 0 ? "true" : "false"}">
            <img alt="${colour.name}" src="${FIXTURE_ORIGIN}/cdn/${colourSlug(colour.name)}.jpg" width="64" height="64" style="width:48px;height:48px;display:block">
          </button>`).join("");
  const swatches = MOBILE_COLOURS.map((colour, c) => `
        <label><input type="radio" name="Color" value="${colour.name}"${c === 0 ? " checked" : ""}><span class="swatch" style="display:inline-block;width:20px;height:20px;border-radius:50%;background:${colour.hex}"></span> ${colour.name}</label>`).join("");
  const sizes = MOBILE_SIZES.map((size, s) => `
        <label><input type="radio" name="Size" value="${size}"${s === 2 ? " checked" : ""}> ${size}</label>`).join("");
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body>
  <div class="shopify-section" id="shopify-section-product" data-section-id="product">
    <media-gallery class="spacing-style media-gallery--carousel" data-presentation="carousel">
      <slideshow-component class="product-media-gallery__slideshow" initial-slide="0" infinite>
        <slideshow-container ref="slideshowContainer">
          <slideshow-slides tabindex="-1" ref="scroller">${slides}
          </slideshow-slides>
        </slideshow-container>
        <slideshow-controls class="slideshow-controls--thumbnails">${thumbs}
        </slideshow-controls>
      </slideshow-component>
    </media-gallery>
    <variant-picker data-template-product-match="true">
      <fieldset class="variant-option--swatches" data-option-name="Color">
        <legend>Color <span class="variant-option__swatch-value">Bay</span></legend>${swatches}
      </fieldset>
      <fieldset data-option-name="Size">
        <legend>Size</legend>${sizes}
      </fieldset>
    </variant-picker>
    <form action="/cart/add" method="post">
      <input type="hidden" name="id" value="50002">
      <button type="submit" name="add">Add to cart</button>
    </form>
    <div class="appai-my-pet" id="appai-my-pet-fixture" data-candidate-id="cand-1" data-product-id="9001" data-shop-domain="petposterous.myshopify.com" data-variants='${variants}' data-option-names="Color::Size" data-selected-variant="50002" data-page-url="${FIXTURE_ORIGIN}/products/tee" data-preview-mode="inline">
      <button type="button" class="appai-my-pet__designs" data-appai-my-pet-designs hidden>Your designs</button>
      <button type="button" class="appai-my-pet__button" data-appai-my-pet-open>My Pet</button>
      <p class="appai-my-pet__plus" data-appai-my-pet-plus hidden></p>
      <div class="appai-my-pet__meta">
        <p class="appai-my-pet__caption" data-subtitle="See your pet on this design">See your pet on this design</p>
      </div>
    </div>
  </div>
  <script src="${FIXTURE_ORIGIN}/assets/appai-my-pet.js" defer></script>
</body>
</html>`;
}

function storageFile(renderId: string, colour: string) {
  return `${renderId}-${colourSlug(colour)}.png`;
}
function heroUrlFor(renderId: string, colour: string) {
  return `${STORAGE_ORIGIN}/storage/v1/object/sign/my-pet/my-pet/previews/${storageFile(renderId, colour)}?token=fixture`;
}
function thumbUrlFor(renderId: string, colour: string) {
  return `${STORAGE_ORIGIN}/storage/v1/render/image/sign/my-pet/my-pet/previews/${storageFile(renderId, colour)}?width=256&height=256&resize=contain&token=fixture`;
}
function colourMapFor(renderId: string) {
  const map: Record<string, string> = {};
  for (const colour of MOBILE_COLOURS) map[colour.name] = heroUrlFor(renderId, colour.name);
  return map;
}

// Two saved designs on a six-colour tee, every colour file already on the
// server. Storage bodies are held for a simulated Slow 4G transfer time.
async function installMobileFixture(page: Page, options: { resolveHold?: (renderId: string) => number } = {}) {
  const heroes: Record<string, Buffer> = {};
  const thumbs: Record<string, Buffer> = {};
  for (const colour of MOBILE_COLOURS) {
    heroes[colourSlug(colour.name)] = solidPng(600, colour.rgb);
    thumbs[colourSlug(colour.name)] = solidPng(32, colour.rgb);
  }
  const hold = (bytes: number) => new Promise<void>((resolve) => setTimeout(resolve, SLOW4G_LATENCY_MS + bytes / SLOW4G_BYTES_PER_MS));
  const downloads: Array<{ kind: "hero" | "thumb"; url: string; at: number; cors: boolean }> = [];
  const recomposites: Array<{ renderId: string; colorName: string; at: number }> = [];
  const selections: Array<{ renderId: string; colorName: string; at: number }> = [];
  const started = Date.now();

  await page.addInitScript(() => {
    localStorage.clear();
    sessionStorage.clear();
    const w = window as unknown as { __appaiLongTasks: number[] };
    w.__appaiLongTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.__appaiLongTasks.push(Math.round(entry.duration));
      }).observe({ type: "longtask", buffered: true });
    } catch {}
  });
  await page.route(`${FIXTURE_ORIGIN}/products/tee`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: mobileFixtureHtml() }));
  await page.route(`${FIXTURE_ORIGIN}/assets/appai-my-pet.js`, (route) => route.fulfill({ status: 200, contentType: "text/javascript", path: FIXTURE_JS }));
  await page.route(`${FIXTURE_ORIGIN}/cdn/**`, async (route) => {
    await hold(TINY_PNG.length);
    await route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG });
  });
  await page.route(`${STORAGE_ORIGIN}/**`, async (route) => {
    const url = route.request().url();
    const slug = colourKey(url);
    const thumb = url.includes("/render/image/");
    const body = (thumb ? thumbs : heroes)[slug];
    if (!body) {
      await route.fulfill({ status: 404, body: "" });
      return;
    }
    downloads.push({ kind: thumb ? "thumb" : "hero", url, at: Date.now() - started, cors: !!route.request().headers().origin });
    await hold(body.length);
    await route.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body });
  });
  await page.route("**/apps/appai/**", async (route) => {
    const url = route.request().url();
    await hold(600);
    if (url.includes("/my-pet/renders")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          renders: [
            { renderId: DESIGN_B, jobId: "11111111-1111-4111-8111-11111111111b", colorName: "Chambray", createdAt: "2026-12-02T10:00:00.000Z", heroUrl: heroUrlFor(DESIGN_B, "Chambray"), thumbnailUrl: thumbUrlFor(DESIGN_B, "Chambray"), previewUrl: heroUrlFor(DESIGN_B, "Chambray") },
            { renderId: DESIGN_A, jobId: "11111111-1111-4111-8111-11111111111a", colorName: "Bay", createdAt: "2026-12-01T10:00:00.000Z", heroUrl: heroUrlFor(DESIGN_A, "Bay"), thumbnailUrl: thumbUrlFor(DESIGN_A, "Bay"), previewUrl: heroUrlFor(DESIGN_A, "Bay") },
          ],
        }),
      });
      return;
    }
    if (url.includes("/my-pet/resolve-render")) {
      const renderId = new URL(url).searchParams.get("renderId") || "";
      const colour = renderId === DESIGN_A ? "Bay" : "Chambray";
      const extra = options.resolveHold ? options.resolveHold(renderId) : 0;
      if (extra > 0) await new Promise<void>((resolve) => setTimeout(resolve, extra));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          renderId,
          jobId: `11111111-1111-4111-8111-11111111111${renderId === DESIGN_A ? "a" : "b"}`,
          previewUrl: heroUrlFor(renderId, colour),
          previewUrlsByColor: colourMapFor(renderId),
          colorName: colour,
          colourNames: MOBILE_COLOURS.map((c) => c.name),
        }),
      });
      return;
    }
    if (url.includes("/my-pet/recomposite") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { renderId?: string; colorName?: string };
      recomposites.push({ renderId: body.renderId || "", colorName: body.colorName || "", at: Date.now() - started });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, renderId: body.renderId, colorName: body.colorName, previewUrl: heroUrlFor(body.renderId || "", body.colorName || "") }),
      });
      return;
    }
    if (url.includes("/my-pet/selection") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { renderId?: string; colorName?: string };
      selections.push({ renderId: body.renderId || "", colorName: body.colorName || "", at: Date.now() - started });
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
      return;
    }
    if (url.includes("/my-pet/cap-status")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, allowed: true, perListingCount: 2, perListingLimit: 3, perListingRemaining: 1 }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  return { downloads, recomposites, selections, started };
}

function heroShowing(page: Page, needle: string) {
  return page.evaluate((wanted) => {
    const imgs = Array.from(document.querySelectorAll("img.product-media__image")) as HTMLImageElement[];
    const hit = imgs.find((img) => (img.currentSrc || img.src || "").includes(wanted));
    return !!(hit && hit.complete && hit.naturalWidth > 0);
  }, needle);
}

const PRESS_EMAIL = "press-reader@gmail.com";
const PRESS_SEND_FAILED = "We couldn't send your email right now, please try again";

async function installPressSignup(page: Page, mode: "success" | "fail") {
  let phase: "open" | "capped" | "unlocked" = "open";
  await page.addInitScript(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.route(`${FIXTURE_ORIGIN}/products/tee`, (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: fixtureHtml(),
  }));
  await page.route(`${FIXTURE_ORIGIN}/assets/appai-my-pet.js`, (route) => route.fulfill({
    status: 200,
    contentType: "text/javascript",
    path: FIXTURE_JS,
  }));
  await page.route(`${FIXTURE_ORIGIN}/renders/**`, (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: TINY_PNG,
  }));
  await page.route("**/apps/appai/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/my-pet/upload-photo")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, photoId: "photo-press" }) });
      return;
    }
    if (url.includes("/my-pet/generate") && !url.includes("generate-status") && route.request().method() === "POST") {
      phase = "capped";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(designBody(PREVIEW_FILE, "33333333-3333-4333-8333-333333333331")),
      });
      return;
    }
    if (url.includes("/my-pet/email-save") && route.request().method() === "POST") {
      const posted = route.request().postDataJSON() as { email?: string; marketingConsent?: boolean };
      expect(posted.email).toBe(PRESS_EMAIL);
      expect(posted.marketingConsent).toBe(true);
      if (mode === "fail") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: false,
            code: "email_save_failed",
            error: "Resend error: You can only send testing emails to your own email address.",
          }),
        });
        return;
      }
      phase = "unlocked";
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
      return;
    }
    if (url.includes("/my-pet/cap-status")) {
      const caps = {
        open: { ok: true, allowed: true, perListingCount: 1, perListingLimit: 2, perListingRemaining: 1, emailBonusAvailable: true, emailBonusApplied: false, emailBonusAmount: 2 },
        capped: {
          ok: true,
          allowed: false,
          perListingCount: 2,
          perListingLimit: 2,
          perListingRemaining: 0,
          emailBonusAvailable: true,
          emailBonusApplied: false,
          emailBonusAmount: 2,
          message: "Sign up to the Petposterous Press for 2 more custom designs.",
        },
        unlocked: { ok: true, allowed: true, perListingCount: 2, perListingLimit: 4, perListingRemaining: 2, emailBonusAvailable: true, emailBonusApplied: true, emailBonusAmount: 2 },
      };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(caps[phase]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, renders: [] }) });
  });
  await page.goto(`${FIXTURE_ORIGIN}/products/tee`);
  await expect(page.locator("[data-appai-my-pet-open]")).toBeVisible();
}

async function openPressSignup(page: Page) {
  await generateOnFixture(page);
  await expect(page.locator(".appai-progress")).toBeHidden({ timeout: 20_000 });
  await page.locator("[data-appai-my-pet-press]").click();
  await page.locator(".appai-my-pet-email").fill(PRESS_EMAIL);
  await page.locator("[data-action='send-email']").click();
}

test.describe("My Pet Press sign-up email", () => {
  test("a non-own address unlocks two more designs when the send is accepted", async ({ page }) => {
    await installPressSignup(page, "success");
    await openPressSignup(page);
    await expect(page.locator("#appai-my-pet-email-status")).toHaveText("You're in! Check your inbox for the save link.");
    await expect(page.locator(".appai-my-pet__caption")).toHaveText("2 of 4 free designs remaining (incl. 2 email bonus).");
  });

  test("a rejected send shows a friendly message and does not unlock the designs", async ({ page }) => {
    await installPressSignup(page, "fail");
    await openPressSignup(page);
    await expect(page.locator("#appai-my-pet-email-status")).toHaveText(PRESS_SEND_FAILED);
    await expect(page.locator("body")).not.toContainText("testing emails");
    await expect(page.locator("[data-appai-my-pet-press]")).toHaveText("Sign up to the Petposterous Press for 2 more custom designs.");
    await expect(page.locator("[data-action='send-email']")).toBeEnabled();
  });
});

const SLOW_RENDER_ID = "55555555-5555-4555-8555-555555555555";
const SLOW_JOB_ID = "66666666-6666-4666-8666-666666666666";
const SLOW_FILE = `${SLOW_RENDER_ID}-black.png`;

async function installSlowGenerate(page: Page) {
  let readyAt = 0;
  await page.addInitScript(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.route(`${FIXTURE_ORIGIN}/products/tee`, (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: fixtureHtml(),
  }));
  await page.route(`${FIXTURE_ORIGIN}/assets/appai-my-pet.js`, (route) => route.fulfill({
    status: 200,
    contentType: "text/javascript",
    path: FIXTURE_JS,
  }));
  await page.route(`${FIXTURE_ORIGIN}/renders/**`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    await route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG });
  });
  await page.route("**/apps/appai/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/my-pet/upload-photo")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, photoId: "photo-slow" }) });
      return;
    }
    if (url.includes("/my-pet/generate") && !url.includes("generate-status") && route.request().method() === "POST") {
      readyAt = Date.now() + 61_000;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, pending: true, jobId: SLOW_JOB_ID }),
      });
      return;
    }
    if (url.includes("/my-pet/generate-status")) {
      if (!readyAt || Date.now() < readyAt) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, pending: true, jobId: SLOW_JOB_ID }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          pending: false,
          jobId: SLOW_JOB_ID,
          renderId: SLOW_RENDER_ID,
          previewUrl: previewUrl(SLOW_FILE),
          previewUrlsByColor: { Black: previewUrl(SLOW_FILE) },
          colorName: "Black",
          colourNames: ["Black"],
        }),
      });
      return;
    }
    if (url.includes("/my-pet/cap-status")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          allowed: true,
          perListingCount: 1,
          perListingLimit: 3,
          perListingRemaining: 2,
          emailBonusAvailable: false,
          emailBonusApplied: false,
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, renders: [] }) });
  });
  await page.goto(`${FIXTURE_ORIGIN}/products/tee`);
  await expect(page.locator("[data-appai-my-pet-open]")).toBeVisible();
}

async function expectSlowGeneratePaints(page: Page) {
  test.setTimeout(150_000);
  await installSlowGenerate(page);
  await generateOnFixture(page);
  await expect(page.locator(".appai-progress")).toBeHidden({ timeout: 100_000 });
  await expect.poll(() => heroShowing(page, SLOW_RENDER_ID), { timeout: 30_000 }).toBe(true);
  await expect(page.locator(".appai-my-pet-hero-wait")).toHaveCount(0);
  await expect(page.locator(".appai-my-pet-opening")).toHaveCount(0);
  const navigations = await page.evaluate(() => performance.getEntriesByType("navigation").length);
  expect(navigations).toBe(1);
}

test.describe("My Pet slow generation paints the hero", () => {
  test("a generation that stays pending for over a minute still paints on desktop without a refresh", async ({ page }) => {
    await expectSlowGeneratePaints(page);
  });
});

test.describe("My Pet slow generation paints the hero on a phone", () => {
  const { defaultBrowserType: _slowBrowser, ...slowPixel } = devices["Pixel 7"];
  test.use({ ...slowPixel });

  test("a generation that stays pending for over a minute still paints on mobile without a refresh", async ({ page }) => {
    await expectSlowGeneratePaints(page);
  });
});

test.describe("My Pet picker on a throttled phone", () => {
  const { defaultBrowserType: _browser, ...pixel7 } = devices["Pixel 7"];
  test.use({ ...pixel7, storageState: { cookies: [], origins: [] } });

  test("rows show real thumbnails within 3 s and never another design's colour", async ({ page, context }) => {
    test.setTimeout(240_000);
    const { downloads, recomposites, started } = await installMobileFixture(page);

    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
      latency: SLOW4G_LATENCY_MS,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

    await page.goto(`${FIXTURE_ORIGIN}/products/tee`);
    const designsBtn = page.locator("[data-appai-my-pet-designs]");
    await expect(designsBtn).toBeVisible({ timeout: 30_000 });
    await expect(designsBtn).toHaveText("Your designs (2)");

    const rgbOf = (c: [number, number, number]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
    const bay = rgbOf(MOBILE_COLOURS[0].rgb);
    const chambray = rgbOf(MOBILE_COLOURS[1].rgb);

    // Row 1 is Design A (older, Bay), row 2 is Design B (Chambray). No
    // swatch is clicked in this test, so each chip must keep its design's
    // colour the whole time; the previous bug painted row 2 with row 1's
    // colour while the sheet was open and the picker re-rendered.
    await page.evaluate(([bayRgb, chambrayRgb]) => {
      const w = window as unknown as { __appaiChipViolations: string[]; __appaiChipSamples: number };
      w.__appaiChipViolations = [];
      w.__appaiChipSamples = 0;
      const expected = [bayRgb, chambrayRgb];
      setInterval(() => {
        const rows = document.querySelectorAll(".appai-my-pet-designs__thumb");
        if (!rows.length) return;
        w.__appaiChipSamples += 1;
        rows.forEach((row, i) => {
          const frame = row.querySelector(".appai-my-pet-designs__frame") as HTMLElement | null;
          const bg = frame ? getComputedStyle(frame).backgroundColor : "";
          if (bg && expected[i] && bg !== expected[i]) {
            const img = row.querySelector("img") as HTMLImageElement | null;
            const shown = !!(img && img.complete && img.naturalWidth > 0 && getComputedStyle(img).opacity === "1");
            w.__appaiChipViolations.push(`row ${i + 1} chip ${bg} (expected ${expected[i]}) image shown=${shown} at ${Math.round(performance.now())}`);
          }
        });
      }, 100);
    }, [bay, chambray]);

    const rowsLoaded = () => page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll(".appai-my-pet-designs__thumb"));
      const states = rows.map((row) => {
        const img = row.querySelector(".appai-my-pet-designs__frame img") as HTMLImageElement | null;
        const spinner = !!row.querySelector(".appai-my-pet-designs__frame > span[aria-hidden]");
        return {
          src: img ? img.currentSrc || img.src || "" : "",
          complete: !!(img && img.complete),
          naturalWidth: img ? img.naturalWidth : 0,
          opacity: img ? getComputedStyle(img).opacity : "",
          spinner,
        };
      });
      const ok = rows.length === 2 && states.every((s) => s.complete && s.naturalWidth > 0 && s.opacity === "1" && !s.spinner);
      return { ok, count: rows.length, srcs: states.map((s) => s.src), states };
    });
    // "ok" or the row states, so a failure says which row was still blank.
    const rowsSettled = async () => {
      const result = await rowsLoaded();
      return result.ok ? "ok" : JSON.stringify(result.states.map((s) => ({ ...s, src: s.src.split("/").pop() })));
    };

    const openAt = Date.now();
    await designsBtn.tap();
    await expect.poll(rowsSettled, { timeout: 3_000, intervals: [100] }).toBe("ok");
    const firstOpen = await rowsLoaded();
    console.log(`[mobile] rows loaded ${Date.now() - openAt} ms after open`);
    // Rows use the 256 px thumbnail, not the full-size file.
    for (const src of firstOpen.srcs) expect(src).toContain("/render/image/");
    expect(colourKey(firstOpen.srcs[0])).toBe("bay");
    expect(colourKey(firstOpen.srcs[1])).toBe("chambray");

    const heroesBeforeTap = downloads.filter((d) => d.kind === "hero").length;
    const tapAt = Date.now();
    await page.locator(".appai-my-pet-designs__thumb").nth(1).tap();
    // The sheet stays open on a phone; the rebuilt rows must be loaded again quickly.
    await expect.poll(rowsSettled, { timeout: 3_000, intervals: [100] }).toBe("ok");
    await expect(page.locator(".appai-my-pet-designs__thumb").nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".appai-my-pet-designs__thumb").nth(1).locator(".appai-my-pet-designs__pair")).toContainText("Chambray");
    await expect(page.locator('variant-picker input[name="Color"]:checked')).toHaveValue("Chambray");

    // Hero: Design B's full-size Chambray file, cover gone once it is painted.
    await expect.poll(async () => {
      const cover = await page.locator(".appai-my-pet-opening, .appai-my-pet-hero-wait").count();
      if (cover) return "cover";
      return (await heroShowing(page, `${DESIGN_B}-chambray`)) ? "hero" : "waiting";
    }, { timeout: 30_000, intervals: [200] }).toBe("hero");
    console.log(`[mobile] hero painted ${Date.now() - tapAt} ms after tap`);

    // Keep watching while the resolve, colour map and any late re-renders land.
    await page.waitForTimeout(6_000);
    const final = await rowsLoaded();
    expect(final.ok).toBe(true);

    const chips = await page.evaluate(() => {
      const w = window as unknown as { __appaiChipViolations: string[]; __appaiChipSamples: number };
      return { violations: w.__appaiChipViolations, samples: w.__appaiChipSamples };
    });
    expect(chips.samples).toBeGreaterThan(20);
    expect(chips.violations).toEqual([]);

    const heroesDuringOpen = downloads.filter((d) => d.kind === "hero").length - heroesBeforeTap;
    const longTasks = await page.evaluate(() => (window as unknown as { __appaiLongTasks: number[] }).__appaiLongTasks.slice());
    const longest = longTasks.length ? Math.max(...longTasks) : 0;
    console.log(`[mobile] recomposite POSTs: ${recomposites.length}; full-size downloads before tap: ${heroesBeforeTap}, during open: ${heroesDuringOpen}; thumbnail downloads: ${downloads.filter((d) => d.kind === "thumb").length}; long tasks: ${longTasks.length}, longest ${longest} ms`);
    console.log(`[mobile] open @${openAt - started}ms tap @${tapAt - started}ms; downloads: ${downloads.map((d) => `${d.kind} ${renderIdFromSrc(d.url).slice(0, 4)}-${colourKey(d.url)}${d.cors ? "" : " no-cors"} @${d.at}ms`).join(", ")}`);

    // Every colour file exists on the server, so an open composes nothing;
    // and a row never asks for a colour that is not its own.
    const offColour = recomposites.filter((r) => !(r.renderId === DESIGN_A && r.colorName === "Bay") && !(r.renderId === DESIGN_B && r.colorName === "Chambray"));
    expect(offColour).toEqual([]);
    expect(recomposites).toEqual([]);
    // The open design's hero was preloaded from the list. The other colour
    // slides take their full-size files once, so a swatch tap is instant;
    // no file is fetched twice (the list used to be fetched twice with new
    // signed URLs, and a CORS-mode mismatch would also miss the cache).
    expect(heroesDuringOpen).toBeLessThanOrEqual(MOBILE_COLOURS.length - 1);
    const heroPaths = downloads.filter((d) => d.kind === "hero").map((d) => d.url.split("?")[0]);
    expect(new Set(heroPaths).size).toBe(heroPaths.length);
    // Before the per-root variants cache a single open was one 11–22 s task at 4x CPU.
    expect(longest).toBeLessThan(3_000);
  });

  // The hero swaps to the tapped design from its list thumbnail before the
  // resolve answers. A swatch tapped in that window used to be painted over
  // by the resolve (which repainted the colour captured at the tap) and
  // saved onto the previous design, whose id the stored record still held.
  test("a swatch tapped while a design is still resolving wins and is saved on that design", async ({ page }) => {
    test.setTimeout(120_000);
    let slowResolve = false;
    const { recomposites, selections } = await installMobileFixture(page, {
      resolveHold: (renderId) => (slowResolve && renderId === DESIGN_B ? 4_000 : 0),
    });

    await page.goto(`${FIXTURE_ORIGIN}/products/tee`);
    const designsBtn = page.locator("[data-appai-my-pet-designs]");
    await expect(designsBtn).toBeVisible({ timeout: 30_000 });
    await expect(designsBtn).toHaveText("Your designs (2)");

    const rows = page.locator(".appai-my-pet-designs__thumb");
    const checkedColour = page.locator('variant-picker input[name="Color"]:checked');
    const done = page.getByRole("button", { name: "Done" });
    // The fixture has no stylesheet, so the sheet's Done button can sit below
    // a full-size row image; a dispatched click does not need it in view.
    const closeSheet = async () => { if (await done.isVisible().catch(() => false)) await done.dispatchEvent("click"); };
    const coverGone = async () => (await page.locator(".appai-my-pet-opening, .appai-my-pet-hero-wait").count()) === 0;

    // Design A first, so the swatch handler is installed and the stored
    // record names A — the state a shopper is in when they open a second design.
    await designsBtn.tap();
    await expect(rows).toHaveCount(2);
    await rows.nth(0).dispatchEvent("click");
    await closeSheet();
    await expect.poll(async () => (await coverGone()) && (await heroShowing(page, `${DESIGN_A}-bay`)), { timeout: 30_000 }).toBe(true);
    await expect(checkedColour).toHaveValue("Bay");
    await page.waitForTimeout(1_000);

    slowResolve = true;
    // The list preloads a resolve into sessionStorage; drop it so this open
    // goes to the (held) server like a design opened from a fresh tab.
    await page.evaluate((id) => sessionStorage.removeItem(`appai_my_pet_resolve_v1:${id}`), DESIGN_B);
    await designsBtn.tap();
    const tapAt = Date.now();
    await rows.nth(1).dispatchEvent("click");
    await expect(checkedColour).toHaveValue("Chambray");
    await closeSheet();
    await page.locator('variant-picker input[value="Black"]').dispatchEvent("click");
    await expect(checkedColour).toHaveValue("Black");
    expect(Date.now() - tapAt, "swatch tapped before the resolve answered").toBeLessThan(3_500);

    // Past the resolve: the swatch, hero and saved colour all say Black.
    await page.waitForTimeout(5_000);
    await expect(checkedColour).toHaveValue("Black");
    await expect.poll(() => heroShowing(page, `${DESIGN_B}-black`), { timeout: 20_000 }).toBe(true);
    await page.waitForTimeout(1_500);
    await expect(checkedColour).toHaveValue("Black");
    // The slide on screen (other slides hold the other colours' files).
    const visibleHero = () => page.evaluate(() => {
      const slide = document.querySelector('slideshow-slide[aria-hidden="false"]');
      const img = slide ? (slide.querySelector("img.product-media__image") as HTMLImageElement | null) : null;
      return img && img.complete && img.naturalWidth > 0 ? (img.currentSrc || img.src || "").split("/").pop() || "" : "";
    });
    expect(await visibleHero()).toContain(`${DESIGN_B}-black`);

    const blackWrites = selections.filter((s) => s.colorName === "Black");
    expect(blackWrites.length).toBeGreaterThan(0);
    expect(blackWrites.map((s) => s.renderId), "Black saved on Design B only").toEqual(blackWrites.map(() => DESIGN_B));
    expect(selections.filter((s) => s.renderId === DESIGN_A && s.colorName !== "Bay")).toEqual([]);
    expect(recomposites.filter((r) => r.renderId === DESIGN_A)).toEqual([]);

    await designsBtn.tap();
    await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(rows.nth(1).locator(".appai-my-pet-designs__pair")).toContainText("Black");
    await expect.poll(async () => colourKey(await rows.nth(1).locator("img").first().evaluate((img) => (img as HTMLImageElement).currentSrc || img.getAttribute("src") || ""))).toBe("black");
    await expect(rows.nth(0).locator(".appai-my-pet-designs__pair")).toContainText("Bay");
  });
});
