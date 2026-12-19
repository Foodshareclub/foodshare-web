import { expect, test } from "@playwright/test";

test.describe("Listing Creation Entry Routes & Auth Guard", () => {
  test("redirects unauthenticated visitors from /new and /food/new to login with preserved destination", async ({
    page,
  }) => {
    await page.goto("/new");
    await expect(page).toHaveURL(/\/auth\/login\?redirect=%2Fnew/);

    await page.goto("/food/new");
    await expect(page).toHaveURL(/\/auth\/login\?redirect=%2Ffood%2Fnew/);
  });

  test("preserves ?type query param across auth redirect for volunteer and organisation creation", async ({ page }) => {
    await page.goto("/new?type=volunteer");
    await expect(page).toHaveURL(/\/auth\/login\?redirect=%2Fnew%3Ftype%3Dvolunteer/);

    await page.goto("/new?type=organisation");
    await expect(page).toHaveURL(/\/auth\/login\?redirect=%2Fnew%3Ftype%3Dorganisation/);
  });

  test("exposes accessible Add listing control from the primary navbar that opens auth modal when signed out", async ({
    page,
  }) => {
    await page.goto("/food");
    await page.waitForLoadState("domcontentloaded");

    const addButton = page.getByRole("button", { name: /add listing|share food/i }).first();
    await expect(addButton).toBeVisible({ timeout: 15000 });
    await addButton.click();

    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 10000 });
  });
});
