import { expect, test } from "@playwright/test";

import { VISUAL_CELLS } from "../../src/app/design-system/manifest";

/**
 * Liquid Glass visual regression.
 *
 * Screenshots every cell of the `/design-system` gallery in both color
 * schemes against committed PNG baselines. Thresholds live in
 * `playwright.visual.config.ts` (maxDiffPixelRatio 0.01, per-pixel threshold
 * 0.2, animations frozen); this file owns selection, ordering, and the
 * manifest↔DOM sync assertion.
 *
 * Baselines are platform- and project-suffixed by the snapshot template; CI
 * (linux/chromium) is the gate. Re-base rules: `e2e/visual/BASELINE.md`.
 */

const GALLERY = "/design-system";

test.describe("Liquid Glass visual regression", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(GALLERY);
    // Wait for fonts + hydration settle so element boxes are final.
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("[data-vr-id]").first()).toBeVisible();
  });

  test("gallery DOM ids match the manifest exactly", async ({ page }) => {
    const domIds = await page
      .locator("[data-vr-id]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-vr-id")));
    expect(domIds).toEqual(VISUAL_CELLS.map((cell) => cell.id));
  });

  for (const scheme of ["light", "dark"] as const) {
    test.describe(`colorScheme: ${scheme}`, () => {
      test.use({ colorScheme: scheme });

      for (const cell of VISUAL_CELLS) {
        test(`cell ${cell.id}`, async ({ page }) => {
          const cellLocator = page.locator(`[data-vr-id="${cell.id}"]`);
          await expect(cellLocator).toHaveScreenshot(`${cell.id}-${scheme}.png`);
        });
      }
    });
  }
});
