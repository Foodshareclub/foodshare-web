import type { Page } from "@playwright/test";

/**
 * Dawn's device-lost signatures, as captured from a page while a WebGPU gate
 * waits:
 *
 * - `OperationError: A valid external Instance reference no longer exists.` —
 *   CI Linux/SwiftShader lane, run 48212490447 (Playwright trace console).
 * - `ValidationError: The GPU device was lost (unknown): A valid external
 *   Instance reference no longer exists.` — local dev under host GPU
 *   contention, w4-remeasure 2026-12-07 run1.
 * - `The GPU device was lost (destroyed): Device was destroyed.` — React
 *   strict-mode remount teardown, web CI run 48361433423 (map page).
 *
 * A device lost this way is never re-created for the document (the decorative
 * shader's `fail()` latches), so a GPU premise expires through no fault of the
 * app. The third arm is vgpu's own no-adapter error: the same expired premise —
 * and it is thrown, not logged, in production builds.
 *
 * This is the single definition for the suite: both the map runtime gate and
 * the GPU paint gate use it, so a new Dawn signature is added once.
 */
const DEVICE_LOST = /device was lost|Instance reference no longer exists|requestAdapter\(\) returned null/i;

/** Whether a page error is known Dawn/WebGPU device-lost teardown noise. */
export function isDeviceLostError(message: string): boolean {
  return DEVICE_LOST.test(message);
}

/**
 * Collect the page errors that should fail a browser-runtime gate. Known
 * device-lost teardown noise is ignored; every other uncaught page error is
 * kept, so a gate that uses this list still fails on a real app fault.
 */
export function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (!isDeviceLostError(error.message)) errors.push(error.message);
  });
  return errors;
}

/**
 * Whether the live API is reachable.
 *
 * The end-to-end suite runs against the estate's own API, not a stub, so
 * it can only answer questions about the app when the API is up. When the
 * API is down, a page that needs it fails with a pile of "element not
 * found" errors, which reads like a broken app and is not one: the app is
 * serving, and the thing it is talking to is not.
 *
 * So the reason is checked once and said out loud. The answer is cached:
 * the API does not come back mid-suite, and the check is a request.
 */
let apiReachable: boolean | undefined;

/**
 * Why the live API cannot be reached, or null when it can.
 *
 * The end-to-end suite runs against the estate's own API, not a stub, so
 * it can only answer questions about the app when the API is up. When the
 * API is down, a page that needs it fails with a pile of "element not
 * found" errors, which reads like a broken app and is not one: the app is
 * serving, and the thing it is talking to is not.
 *
 * So the reason is checked once and said out loud. The answer is cached:
 * the API does not come back mid-suite, and the check is a request.
 */
export async function liveApiUnavailableReason(): Promise<string | null> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) {
    return "NEXT_PUBLIC_SUPABASE_URL is not set, so the live API cannot be reached";
  }
  if (apiReachable === undefined) {
    try {
      // Any HTTP response proves the API is reachable: the server answered,
      // even when the answer is an error status. This probe carries no
      // apikey, so a healthy Supabase replies 401 to /auth/v1/settings —
      // gating on response.ok conflated "the server said no" with "the
      // server is not there" and skipped the map runtime test on every run
      // (measured 2026-12-07: http=401 against a live, answering API while
      // /rest/v1/ returned 200 with the anon key). Only a fetch() throw —
      // DNS failure, refused connection, the 15s timeout — means the API is
      // genuinely unreachable.
      await fetch(`${base}/auth/v1/settings`, {
        signal: AbortSignal.timeout(15000),
      });
      apiReachable = true;
    } catch {
      apiReachable = false;
    }
  }
  return apiReachable ? null : "the live API is unreachable, so this cannot be answered";
}

/**
 * Wait for page to finish hydrating (SSR apps show loading spinners initially)
 * This waits for the loading spinner to disappear and actual content to appear.
 */
export async function waitForHydration(page: Page, options: { timeout?: number } = {}) {
  const { timeout = 30000 } = options;

  // Wait for the loading spinner to disappear (if present)
  const spinner = page.locator('.animate-spin, [class*="loading"], [class*="spinner"]');
  try {
    await spinner.waitFor({ state: "hidden", timeout: timeout });
  } catch {
    // Spinner may not exist on some pages
  }

  // Wait for domcontentloaded
  await page.waitForLoadState("domcontentloaded");

  // Small delay for hydration to complete - wait for any visible content
  try {
    await page.waitForSelector(":visible", { timeout: 2000, state: "visible" });
  } catch {
    // Content may not be immediately visible; continue anyway
  }
}

/**
 * Wait for a specific content element to appear (not just loading state)
 */
export async function waitForContent(page: Page, selector: string, options: { timeout?: number } = {}) {
  const { timeout = 30000 } = options;

  try {
    await page.waitForSelector(selector, { timeout, state: "visible" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Safe navigation that waits for actual content, not just networkidle
 */
export async function navigateAndWait(
  page: Page,
  url: string,
  contentSelector: string,
  options: { timeout?: number } = {},
) {
  const { timeout = 30000 } = options;

  await page.goto(url);
  await waitForContent(page, contentSelector, { timeout });
  await waitForHydration(page, { timeout: 5000 });
}
