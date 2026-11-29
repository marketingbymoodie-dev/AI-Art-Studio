import { expect, test, type Page } from "@playwright/test";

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

function colourKey(src: string) {
  const file = decodeURIComponent(src.split("?")[0].split("/").pop() || "").toLowerCase();
  const match = file.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-([a-z0-9-]+))?\.png/);
  return match ? match[1] || "base" : file;
}

function renderIdFromSrc(src: string) {
  const match = src.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match ? match[0].toLowerCase() : "";
}

async function openStore(page: Page, path: string) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  const password = page.getByRole("textbox", { name: "Enter store password" });
  await page.waitForFunction(() => {
    const text = document.body?.innerText || "";
    return text.includes("password protected") || !!document.querySelector("media-gallery, main, #MainContent");
  }, undefined, { timeout: 15_000 });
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
      return rect.width > 8 && rect.height > 8;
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

async function ensureWhiteThen(page: Page, nextColour: string) {
  const current = await checkedColour(page);
  if (current !== "White") await clickColour(page, "White");
  await expect
    .poll(async () => {
      const state = await heroState(page);
      if (state.spinner || !state.complete || !state.preview) return "";
      return colourKey(state.src);
    }, { timeout: 20_000 })
    .toBe("white");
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

async function openZoom(page: Page) {
  await clickVisibleHero(page);
  await expect(page.locator("dialog[open]")).toBeVisible();
}

async function visibleZoomSrc(page: Page) {
  return page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll("dialog[open] .dialog-zoomed-gallery > li img")) as HTMLImageElement[];
    let best: HTMLImageElement | undefined;
    let bestArea = -1;
    for (const img of imgs) {
      const rect = img.getBoundingClientRect();
      if (rect.width < 80 || rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = img;
        bestArea = area;
      }
    }
    const chosen = best || imgs[0];
    return chosen ? chosen.currentSrc || chosen.getAttribute("src") || "" : "";
  });
}

async function closeZoomWith(page: Page, how: "x" | "image" | "escape") {
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  if (how === "x") {
    await dialog.locator('button[aria-label="Close"]').click();
  } else if (how === "image") {
    await dialog.locator(".dialog-zoomed-gallery li").first().click();
  } else {
    await page.keyboard.press("Escape");
  }
  await expect(page.locator("dialog[open]")).toHaveCount(0, { timeout: 5_000 });
}

function sizeRadios(page: Page) {
  return page.locator('[data-bmp-size-fieldset] input[type="radio"]:checked');
}

test.describe("My Pet on Pet Stage", () => {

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
    await openStore(page, LETTING);
    await waitForSavedDesign(page);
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

    const colour = await checkedColour(page);
    const order = await thumbs.count();
    for (let i = 0; i < order; i++) {
      const thumb = thumbs.nth(i);
      const panel = page.locator(".appai-my-pet-designs-backdrop");
      if (!(await panel.isVisible())) {
        await page.getByRole("button", { name: /Your designs/ }).click();
      }
      await expect(thumb).toBeVisible();
      const wasCurrent = (await thumb.getAttribute("aria-pressed")) === "true";
      const before = renderIdFromSrc((await heroState(page)).src);
      await thumb.click({ force: true });
      await expect
        .poll(async () => {
          const state = await heroState(page);
          if (!state || state.spinner || !state.complete) return "";
          return renderIdFromSrc(state.src);
        }, { timeout: 40_000 })
        .not.toBe("");
      const after = await heroState(page);
      expect(renderIdFromSrc(after.src)).not.toBe("");
      expect(await checkedColour(page)).toBe(colour);
      if (!wasCurrent) expect(renderIdFromSrc(after.src)).not.toBe(before);
    }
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

    await openStore(page, "/collections/all");
    await page.locator('a[href*="nice-socks-take-them-off-softstyle-tee-softstyle"]').first().click({ force: true });
    const fromCollection = await waitForSavedDesign(page);
    expect(renderIdFromSrc(fromCollection.src)).toBe(id);
  });

  test("zoom opens on the current image and closes with X, the image, and Escape", async ({ page }) => {
    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    const previous = await ensureWhiteThen(page, "Sport Grey");
    await expectColourLeftPrevious(page, previous);
    const gallery = await heroState(page);

    await openZoom(page);
    const zoomed = await visibleZoomSrc(page);
    expect(renderIdFromSrc(zoomed)).toBe(renderIdFromSrc(gallery.src));
    expect(colourKey(zoomed)).toBe(colourKey(gallery.src));
    await closeZoomWith(page, "x");
    expect((await heroState(page)).preview).toBe(true);

    await openZoom(page);
    await closeZoomWith(page, "image");
    await openZoom(page);
    await closeZoomWith(page, "escape");

    await clickColour(page, "White");
    await clickVisibleHero(page);
    await expect(page.locator("dialog[open]")).toBeVisible({ timeout: 5_000 });
    await closeZoomWith(page, "escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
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
    const beforeId = renderIdFromSrc((await heroState(page)).src);
    await other.click({ force: true });
    await expect.poll(async () => {
      const state = await heroState(page);
      if (!state || state.spinner || !state.complete) return beforeId;
      return renderIdFromSrc(state.src);
    }, { timeout: 40_000 }).not.toBe(beforeId);

    await openStore(page, SOCKS);
    await waitForSavedDesign(page);
    await page.locator("product-form-component").getByRole("button", { name: "Add to cart" }).first().click();
    await expect(page.getByText(/select a size/i).first()).toBeVisible();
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
});
