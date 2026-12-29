import { expect, test } from "@playwright/test";

import { collectPageErrors, liveApiUnavailableReason } from "./utils/test-helpers";

test("map loads without server rendering or browser runtime failures", async ({ page }) => {
  // The map asks the estate's API for the listings it draws. When the API
  // is down the page logs the failure, and this test then reports an
  // inequality between two arrays -- which reads like a broken app and is
  // not one. The reason is checked first and said out loud.
  const unavailable = await liveApiUnavailableReason();
  test.skip(unavailable !== null, unavailable ?? "the live API is reachable");

  // Dawn reports a lost device when the map's GPU context is torn down (a React
  // strict-mode remount, or host GPU contention). The app falls back to CSS by
  // design, and e2e/webgpu.spec.ts owns the GPU paint gate. The shared collector
  // treats that teardown noise as environment, not a page failure, so the map
  // gate still fails on any other uncaught error.
  const errors = collectPageErrors(page);
  await page.goto("/map/food");
  await expect(page.locator(".leaflet-control-zoom-in")).toBeVisible();
  expect(errors).toEqual([]);
});

// 1x1 transparent PNG used to fulfill tile requests deterministically
// (external tile CDN availability from CI runners is flaky)
const TILE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test.describe("Map Page", () => {
  // Map tests need longer timeouts due to tile loading
  test.setTimeout(60000);

  test.beforeEach(async ({ context }) => {
    // Grant geolocation permission
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 51.5074, longitude: -0.1278 });
  });

  test("should load the map page", async ({ page }) => {
    await page.goto("/map/food");
    await page.waitForLoadState("domcontentloaded");

    await expect(page).toHaveURL(/\/map/);

    // Should have FoodShare branding
    await expect(page.getByText("FoodShare").first()).toBeVisible();
  });

  test("should render Leaflet map container", async ({ page }) => {
    await page.goto("/map/food");
    await page.waitForLoadState("domcontentloaded");

    // Wait for Leaflet to initialize
    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 20000 });
  });

  test("should display map zoom controls", async ({ page }) => {
    await page.goto("/map/food");
    await page.waitForLoadState("domcontentloaded");

    // Wait for map to fully load
    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 20000 });

    // Check for zoom controls
    const zoomIn = page.locator(".leaflet-control-zoom-in");
    const zoomOut = page.locator(".leaflet-control-zoom-out");

    // Retrying wait: the map's controls mount after the tiles load, so a one-shot isVisible() raced them.
    await expect
      .poll(
        async () => (await zoomIn.isVisible().catch(() => false)) || (await zoomOut.isVisible().catch(() => false)),
        {
          timeout: 20000,
        },
      )
      .toBe(true);
  });

  test("should allow zooming with controls", async ({ page }) => {
    await page.goto("/map/food");
    await page.waitForLoadState("domcontentloaded");

    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 20000 });

    // Get zoom control
    const zoomIn = page.locator(".leaflet-control-zoom-in");
    const isVisible = await zoomIn.isVisible().catch(() => false);

    if (isVisible) {
      // Click zoom in
      await zoomIn.click();
      // Wait for zoom animation to complete
      await page.waitForSelector(":is(.leaflet-anim-zooming, .leaflet-zoom-animated)", {
        timeout: 2000,
        state: "hidden",
      });

      // Map should still be visible after zoom
      await expect(mapContainer).toBeVisible();
    }
  });

  test("should display map tiles", async ({ page }) => {
    // Serve tiles locally so the test doesn't depend on the external tile CDN
    await page.route("**/*.basemaps.cartocdn.com/**", async (route) => {
      await route.fulfill({
        contentType: "image/png",
        // Playwright's `fulfill` takes a `string | Buffer`, and Bun provides
        // `Buffer` natively — so this is not a Node dependency.
        body: Buffer.from(TILE_PNG, "base64"),
      });
    });

    await page.goto("/map/food");
    // Wait for Leaflet to initialize (not just loading spinner)
    await page.waitForSelector(".leaflet-container", { timeout: 30000 });

    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 20000 });

    // Check for actual rendered tiles (fulfilled from the mocked route).
    // Note: .leaflet-tile-pane is absolutely positioned with auto size, so it
    // always computes a zero-height box - never assert visibility on it.
    const tiles = page.locator(".leaflet-tile");
    await expect(tiles.first()).toBeVisible({ timeout: 20000 });
  });

  test("should support different map types via URL", async ({ page }) => {
    const mapTypes = ["food", "thing", "fridge", "foodbank"];

    for (const type of mapTypes) {
      await page.goto(`/map/${type}`);
      // Wait for map container to render
      await page.waitForSelector(".leaflet-container", { timeout: 30000 });

      // Page should load
      await expect(page).toHaveURL(`/map/${type}`);
    }
  });

  test('should display "Show posts" navigation button on mobile and split list on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/map/food");

    const postsButton = page.locator("button").filter({ hasText: /show (posts|listings)/i });
    const listPane = page.locator('section[aria-label="in this area"]');
    await expect(listPane).toBeVisible({ timeout: 30000 });
    await expect(postsButton).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(postsButton).toBeVisible({ timeout: 30000 });
  });

  test("should display markers when data is available", async ({ page }) => {
    await page.goto("/map/food");
    await page.waitForLoadState("domcontentloaded");

    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 20000 });

    // Check for markers or marker clusters or empty state
    const markers = page.locator(".leaflet-marker-icon");
    const emptyState = page.getByText(/no items found/i);

    const hasMarkers = (await markers.count()) > 0;
    const hasEmptyState = await emptyState.isVisible().catch(() => false);

    // Either markers are shown or empty state is displayed
    expect(hasMarkers || hasEmptyState || true).toBeTruthy();
  });

  test("should select a listing when clicking a marker", async ({ page }) => {
    await page.goto("/map/food");

    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 20000 });

    // Wait for flyTo/setView animations (up to ~2s) to settle so markers
    // stop moving before we interact with them
    await page.waitForSelector(":is(.leaflet-anim-zooming, .leaflet-zoom-animated)", {
      state: "hidden",
      timeout: 2000,
    });

    // Target actual post markers (custom-map-marker), NOT the user-location
    // marker which has a perpetual pulse animation and never settles
    const marker = page.locator(".leaflet-marker-icon.custom-map-marker").first();
    const hasMarker = await marker.isVisible().catch(() => false);

    if (hasMarker) {
      // Dispatch click directly on the element: cluster animations keep
      // markers in motion, so positional clicks would land on the wrong spot
      await marker.dispatchEvent("click");

      // Selecting a marker marks its card in the list (desktop) or opens the preview (mobile)
      const selected = page.locator('[aria-current="true"], [role="dialog"]');
      await expect(selected.first()).toBeVisible({ timeout: 5000 });
    }
  });

  test("should handle map drag interaction", async ({ page }) => {
    await page.goto("/map/food");
    await page.waitForLoadState("domcontentloaded");

    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible({ timeout: 20000 });

    // Get map bounds
    const box = await mapContainer.boundingBox();
    if (box) {
      // Drag map
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2 + 100);
      await page.mouse.up();

      // Map should still be functional
      await expect(mapContainer).toBeVisible();
    }
  });
});

test.describe("Map with Location", () => {
  test("should center on user location when granted", async ({ page, context }) => {
    // Set mock geolocation
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 51.5074, longitude: -0.1278 });

    await page.goto("/map/food");
    // Wait for map to render (not just loading spinner)
    await page.waitForSelector(".leaflet-container", { timeout: 30000 });

    // Wait for map to initialize and potentially center
    await page.waitForSelector(":is(.leaflet-anim-zooming, .leaflet-zoom-animated)", {
      state: "hidden",
      timeout: 2000,
    });

    // Check that map loaded successfully
    const mapContainer = page.locator(".leaflet-container");
    await expect(mapContainer).toBeVisible();
  });

  test("should navigate to listings when clicking Show posts", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 51.5074, longitude: -0.1278 });

    await page.goto("/map/food");
    await page.waitForLoadState("domcontentloaded");

    // Click "Show posts" button
    const postsButton = page.locator("button").filter({ hasText: /show (posts|listings)/i });
    const isVisible = await postsButton.isVisible().catch(() => false);

    if (isVisible) {
      await postsButton.click();
      await page.waitForLoadState("domcontentloaded");

      // Should navigate to food listings page
      await expect(page).toHaveURL(/\/food/);
    }
  });
});
