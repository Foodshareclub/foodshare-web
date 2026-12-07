// Warm the dev server before the first test hits it.
//
// `next dev` compiles on demand: route modules when the HTML is requested,
// client chunks when the browser requests them, images through the
// optimizer. A freshly started server plus the suite's first navigations
// is a cold-start storm — observed 2026-12-07: the first four tests each
// hit `goto: Timeout 30000ms exceeded` on a loaded host, then everything
// settled to 3-11s once the routes were compiled. Route-only fetch
// warm-up is not enough: fetching HTML does not execute the <script>
// tags, so the first real browser still pays the chunk-compile cost.
//
// So: load the highest-traffic routes in a real browser first (compiles
// routes + chunks + images exactly like a test page does), then fetch the
// remaining routes server-side. Sequential, no 30s deadline pressure —
// one compile at a time. On the production server (`next start`, the CI
// path) everything is prebuilt and this costs a few seconds.
//
// Best effort: a route that fails or times out is reported and skipped —
// tests still assert against the real pages, and nothing here can make a
// broken route pass.
const BROWSER_ROUTES = ["/", "/map/food", "/auth/login", "/food", "/forum", "/auth/forgot-password"];

const FETCH_ROUTES = [
  "/terms",
  "/privacy",
  "/help",
  "/feedback",
  "/donation",
  "/challenge",
  "/settings",
  "/profile",
  "/my-posts",
  "/forum/new",
  "/food/new",
];

const PER_ROUTE_TIMEOUT_MS = 120_000;
// A wedged server must not stall the whole suite: after this budget the
// remaining routes are skipped and the tests judge for themselves.
const OVERALL_BUDGET_MS = 8 * 60_000;

export default async function globalSetup(): Promise<void> {
  const base = process.env.PLAYWRIGHT_BASE_URL || "http://localhost:3030";
  const deadline = Date.now() + OVERALL_BUDGET_MS;

  // Pass 1: real browser loads — compiles routes, client chunks, and the
  // image optimizer for the routes the suite hits most.
  let browser;
  try {
    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    for (const route of BROWSER_ROUTES) {
      if (Date.now() > deadline) break;
      const started = Date.now();
      try {
        await page.goto(`${base}${route}`, {
          // domcontentloaded, not load: the document and its blocking
          // chunks are done (the expensive compiles), without waiting on
          // images/externals — and a finished document means no long
          // render is left abandoned in the server's queue.
          waitUntil: "domcontentloaded",
          timeout: PER_ROUTE_TIMEOUT_MS,
        });
        console.log(`[e2e warmup] ${route} loaded in ${Date.now() - started}ms`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.log(
          `[e2e warmup] ${route} browser load failed after ${Date.now() - started}ms: ${reason.slice(0, 120)}`,
        );
      }
    }
    await page.close();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`[e2e warmup] browser pass skipped: ${reason.slice(0, 120)}`);
  } finally {
    await browser?.close().catch(() => {});
  }

  // Pass 2: server-side fetch for the remaining routes (single-hit pages;
  // their chunk cost is one route at a time during tests, inside budget).
  for (const route of FETCH_ROUTES) {
    if (Date.now() > deadline) {
      console.log("[e2e warmup] budget exhausted, skipping remaining routes");
      break;
    }
    const started = Date.now();
    try {
      const response = await fetch(`${base}${route}`, {
        signal: AbortSignal.timeout(PER_ROUTE_TIMEOUT_MS),
      });
      await response.arrayBuffer();
      console.log(`[e2e warmup] ${route} -> ${response.status} in ${Date.now() - started}ms`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`[e2e warmup] ${route} -> failed after ${Date.now() - started}ms: ${reason.slice(0, 120)}`);
    }
  }
}
