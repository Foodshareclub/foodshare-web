#!/usr/bin/env bun
/**
 * First-load bundle budget.
 *
 * The previous version of this script summed every chunk in
 * `.next/static/chunks` and compared it to a 7 MB budget. Two problems, both of
 * which made it incapable of catching the regressions it existed for:
 *
 *   1. It measured the *whole build*, not any route. A change that added
 *      200 KB to the client bundle of every page passed, because 200 KB against
 *      5.8 MB of total was noise.
 *   2. It measured raw bytes only. Raw and what a user downloads differ by
 *      roughly 3.4x here, so the number in the report was not a number anyone
 *      experiences.
 *
 * The floor is the number that matters: the static legal pages (`/privacy`,
 * `/terms`, `/help`) render a page of text and a navbar, and they were
 * shipping 1.49 MB raw / ~453 KB gzip of JavaScript. That floor is the size of
 * the root layout's dependency graph — anything the layout imports is paid for
 * by all 70 routes — so it is the budget worth holding down.
 *
 * What is measured, per route, from `.next/diagnostics/route-bundle-stats.json`
 * (emitted by the Turbopack build):
 *
 *   - raw first-load JS, and the gzip size of exactly those chunks
 *   - the shared floor: the gzip cost common to every route, which is the layout
 *   - global CSS, which is render-blocking in <head> on every page
 *
 * Budgets are a ratchet, not a target: each is a ceiling that a change has to
 * argue with. Lower them as the numbers come down.
 *
 * Usage: bun run build && bun scripts/check-bundle-size.ts
 */

import { existsSync, readFileSync, readdirSync, statSync } from "bun:fs";
import { join } from "bun:path";

const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";
const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";

const ROOT = process.env.BUNDLE_CHECK_ROOT ?? join(import.meta.dir, "..");
const STATS_PATH = join(ROOT, ".next", "diagnostics", "route-bundle-stats.json");
const CHUNKS_DIR = join(ROOT, ".next", "static", "chunks");

const KB = 1024;

interface RouteStats {
  route: string;
  firstLoadUncompressedJsBytes: number;
  firstLoadChunkPaths: string[];
}

interface Budget {
  label: string;
  limitKB: number;
  actualKB: number;
  /** Routes over the budget, for the failure message. */
  offenders?: string[];
}

function fail(message: string): never {
  console.error(`${RED}${BOLD}${message}${RESET}`);
  process.exit(1);
}

// Gated so the pure helpers above can be imported by tests without this
// module deciding to read the build output and exit the process on import.
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/**
 * The CSS files linked in <head> of every prerendered page — the intersection,
 * not the union. Route-specific stylesheets are linked by a handful of pages
 * and are not render-blocking everywhere, so counting them overstates the
 * first-load cost on the pages that never load them.
 *
 * Pure, so it can be tested without a build: takes page HTML, returns the
 * chunk filenames every page links.
 */
export function globalCssFiles(pages: string[]): string[] {
  if (pages.length === 0) return [];

  const cssPerPage = pages.map(
    (html) => new Set([...html.matchAll(/href="([^"]*\.css)"/g)].map((m) => m[1].split("/").pop()!)),
  );

  return [...cssPerPage[0]].filter((file) => cssPerPage.every((set) => set.has(file)));
}

// Global CSS: the stylesheets linked in <head> of *every* prerendered page.
// Summing every chunk in the directory counts route-specific CSS that most
// pages never load, which is not render-blocking and not what this budget is
// for. The intersection across pages is.
//
// Tailwind emits the union of every utility used anywhere in the app from a

if (import.meta.main) {
  if (!existsSync(STATS_PATH)) {
    fail(`No route bundle stats at ${STATS_PATH}. Run 'bun run build' first.`);
  }

  const routes: RouteStats[] = JSON.parse(readFileSync(STATS_PATH, "utf8"));

  if (!Array.isArray(routes) || routes.length === 0) {
    fail(`Route bundle stats at ${STATS_PATH} is empty or not an array.`);
  }

  /**
   * gzip a file the way a server would serve it.
   *
   * Level 9 rather than the default 6: a budget that depends on the compressor's
   * mood is a budget that fails for the wrong reason. It is slightly slower and
   * this script touches a few hundred files.
   */
  const gzipSizeCache = new Map<string, number>();
  const missingChunks = new Set<string>();

  function gzipSizeOf(relativePath: string): number {
    const cached = gzipSizeCache.get(relativePath);
    if (cached !== undefined) return cached;

    const absolute = join(ROOT, relativePath);
    if (!existsSync(absolute)) {
      missingChunks.add(relativePath);
      return 0;
    }

    const size = Bun.gzipSync(readFileSync(absolute), { level: 9 }).length;
    gzipSizeCache.set(relativePath, size);
    return size;
  }

  /**
   * The floor: bytes every route pays.
   *
   * Computed as the intersection of every route's first-load chunks, which is the
   * layout plus the framework runtime. Reported because it is the number that a
   * careless root-layout import moves, and it moves it for every page at once.
   */
  function sharedFloorChunks(routeList: RouteStats[]): Set<string> {
    if (routeList.length === 0) return new Set();

    const shared = new Set(routeList[0].firstLoadChunkPaths);
    for (const route of routeList.slice(1)) {
      const theirs = new Set(route.firstLoadChunkPaths);
      for (const chunk of shared) {
        if (!theirs.has(chunk)) shared.delete(chunk);
      }
    }
    return shared;
  }

  function sumGzip(paths: Iterable<string>): number {
    let total = 0;
    for (const path of paths) total += gzipSizeOf(path);
    return total;
  }

  const floorChunks = sharedFloorChunks(routes);
  const floorGzipKB = Math.round(sumGzip(floorChunks) / KB);

  // Per-route gzip, worst first.
  const routeGzip = routes
    .map((route) => ({
      route: route.route,
      gzipKB: Math.round(sumGzip(route.firstLoadChunkPaths) / KB),
    }))
    .sort((a, b) => b.gzipKB - a.gzipKB);

  const worstGzip = routeGzip[0];
  const worstRaw = routes.reduce((a, b) => (a.firstLoadUncompressedJsBytes > b.firstLoadUncompressedJsBytes ? a : b));

  if (missingChunks.size > 0) {
    const sample = [...missingChunks].slice(0, 5).join("\n  ");
    fail(
      `Bundle check failed closed: ${missingChunks.size} chunk file(s) referenced by ${STATS_PATH} are missing:\n  ${sample}\nRun a complete 'bun run build' before checking bundle budgets.`,
    );
  }

  // single root import, which is why the global sheet is large.
  const APP_DIR = join(ROOT, ".next", "server", "app");
  if (!existsSync(APP_DIR) || !existsSync(CHUNKS_DIR)) {
    fail(
      `Bundle check failed closed: expected ${APP_DIR} and ${CHUNKS_DIR} to exist. Run a complete 'bun run build' first.`,
    );
  }
  // _global-error.html is the error boundary: it links no stylesheets, so it
  // would empty the intersection. It is not a page.
  const pages = walk(APP_DIR)
    .filter((f) => f.endsWith(".html") && !f.endsWith("_global-error.html"))
    .map((f) => readFileSync(f, "utf8"));

  if (pages.length === 0) {
    fail(`Bundle check failed closed: no prerendered HTML pages found under ${APP_DIR}.`);
  }

  const globalFiles = globalCssFiles(pages);
  if (globalFiles.length === 0) {
    fail(`Bundle check failed closed: no shared global CSS files found across ${pages.length} prerendered page(s).`);
  }

  const globalCssKB = globalFiles.reduce((sum, file) => sum + statSync(join(CHUNKS_DIR, file)).size / KB, 0);
  const globalCssGzipKB = Math.round(
    globalFiles.reduce((sum, file) => sum + gzipSizeOf(join(".next", "static", "chunks", file)), 0) / KB,
  );

  /**
   * Budgets: committed constants, deliberately not derived from the build they
   * check.
   *
   * The first version of this file computed each ceiling from the current
   * measurement. Mutation-testing it exposed why that is worthless: raising a
   * route's size in the stats raised the budget that route was then measured
   * against, and it passed. A budget that follows the thing it limits is not a
   * budget.
   *
   * So these are numbers in the source, to be lowered by hand when the bundle
   * genuinely improves — which is the only way the change is visible in review.
   *
   * Re-derive after a build: `bun scripts/check-bundle-size.ts` prints every
   * actual, and each budget here is that actual plus ~2%, rounded up to 5 KB (raw
   * JS to 10 KB) so measurement noise cannot fail a build.
   *
   * Where they came from, and what they lock in: 475 / 1530 / 385 / 460 were
   * measured after removing four things from the root layout's dependency graph —
   * the `@/lib/utils` barrel (which reached the browser Supabase client through
   * lib/security/mfa), framer-motion (via the toast provider), the `@/hooks`
   * barrel, and `useAuth` in the navbar. That took the shared floor from 453 KB
   * gzip to 377 KB. Two of the largest chunks in the floor are the React and
   * Next.js runtimes, 135 KB gzip together, and are not reducible from here; the
   * headroom worth fighting for is in the remaining ~240 KB.
   *
   * The CSS ceiling is the one that has to move for new *design*, rather than
   * for a new dependency. 460 → 495 → 500, and the reason is worth reading
   * before moving it again:
   *
   *   - The growth is the homepage: a hero, a category grid, a three-step
   *     explainer and a CTA, built from gradients, layered shadows and
   *     backdrop filters. Measured by utility family, the sheet's two largest
   *     groups are `from-*`/`to-*`/`via-*` gradient stops at 105 KB (23%) and
   *     `shadow-*` at 25 KB, and those two groups are essentially all of the
   *     increase. This is the design, not waste in it.
   *   - The sheet is global because Tailwind v4 emits one stylesheet containing
   *     every utility used anywhere in the app, so homepage-only classes land
   *     here too. Splitting them out is not available: the CSS chunk is a
   *     single shared asset, and nothing about a utility's usage makes it
   *     route-scoped.
   *   - Scoping the typography plugin out of the global sheet was tried and
   *     does not work. Moving `@plugin "@tailwindcss/typography"` (35 KB of
   *     the sheet) into a stylesheet imported only by the content pages leaves
   *     it in the global sheet, because the directive is only honoured in the
   *     Tailwind entry: in a route-level CSS file it silently emits nothing,
   *     and every `prose-*` variant then renders unstyled. `check:classes`
   *     caught it — which is the guard earning its keep on the one change that
   *     would have shipped a silent visual regression on 6 routes.
   *
   * So the honest lever is the ceiling, raised once and stated here. The next
   * person to want CSS back should reach for the shadow scale, not this number:
   * 65 unique `shadow-[…]` arbitrary values predate the homepage and are the
   * larger and more tractable target.
   */
  const WORST_ROUTE_GZIP_BUDGET_KB = 475;
  const WORST_ROUTE_RAW_BUDGET_KB = 1530;
  // 385 → 395, re-based 2026-12-06 (B-3-3) and stated here, as the CSS ceiling
  // above was. Measured floor: 371.6 KB gzip across two independent trees on
  // that date (9b192a80 → 371, 635a8b0e → 372, gate rounding); the November
  // audit evidence (376) is stale. Composition of the 26 shared chunks: React +
  // Next runtimes ~130 KB (not reducible from here), supabase-js 64.3 KB, and
  // legitimate shell code — navbar cluster ~33 KB, radix + floating-ui ~49 KB,
  // react-query/toast ~13 KB, next-intl ~12 KB, next-themes, zustand, lucide.
  // The one large cut left is supabase-js: it reaches the floor only through
  // the navbar's interactive cluster (SearchBar's useSearchSuggestions and
  // NotificationCenter), and deferring those changes when the bell badge, chat
  // unread count and search suggestions become live — a UX-timing refactor that
  // wants its own review, not a squeeze at the end of a headroom card. 395 is
  // actual ÷ 0.95 rounded up to the 5 KB convention, restoring the ≥5% headroom
  // B-3-3 asks for. Ratchet: lower this again by hand when the navbar
  // supabase deferral lands.
  const SHARED_FLOOR_GZIP_BUDGET_KB = 395;
  // 495 → 500, re-based 2026-12-06 (B-3-4) and stated here, as the floor
  // budget's re-base and the 460 → 495 move above were. Measured global CSS:
  // 472.6 KB raw across three intersection stylesheets on that date (gate
  // rounds to 473); the November audit evidence (483/495 = 2.4%) is stale —
  // the modulize/dead-export sweeps landed after it. Composition of the
  // 465.7 KB main sheet, parsed rule-by-rule: ~107 KB of
  // `@supports (color:color-mix(…))` wrappers Tailwind v4 emits around every
  // opacity-modified utility (737 blocks, not app code), ~80 KB gradient
  // stops and ~56 KB `prefers-color-scheme:dark` rules backing the 515
  // `dark:` utilities the design uses, ~44 KB `(hover:hover)` wrappers, and
  // ~31.5 KB of typography prose — every prose class the sheet emits is used
  // in src, and the @plugin directive cannot be scoped out of the global
  // sheet (tried; see above). The handwritten styles (~42 KB across
  // src/styles/*.css) are fully referenced: every class selector appears in
  // src, and all 34 keyframes are reachable (animate-[float_…], inline
  // animation styles, tw-animate-css enter/exit). There is no safe cut left:
  // the only lever that could reach the target is consolidating the 46
  // emitted arbitrary `shadow-[…]` rules (~10 KB) onto a named shadow scale —
  // a visual refactor of the shadow scale the note above already names as the
  // right next target, and one that wants its own review rather than a
  // squeeze at the end of a headroom card. So the budget takes the card's
  // sanctioned alternative: 500 = actual ÷ 0.95 rounded up to the 5 KB
  // convention, restoring ≥5% headroom (5.4% at 473). Ratchet: lower this
  // again by hand when the shadow-scale consolidation lands.
  const GLOBAL_CSS_RAW_BUDGET_KB = 500;

  const BUDGETS: Budget[] = [
    {
      label: "Worst route, gzip JS",
      limitKB: WORST_ROUTE_GZIP_BUDGET_KB,
      actualKB: worstGzip.gzipKB,
      offenders: routeGzip.filter((r) => r.gzipKB > WORST_ROUTE_GZIP_BUDGET_KB).map((r) => `${r.route} ${r.gzipKB}KB`),
    },
    {
      label: "Worst route, raw JS",
      limitKB: WORST_ROUTE_RAW_BUDGET_KB,
      actualKB: Math.round(worstRaw.firstLoadUncompressedJsBytes / KB),
      offenders: routes
        .filter((r) => r.firstLoadUncompressedJsBytes / KB > WORST_ROUTE_RAW_BUDGET_KB)
        .map((r) => `${r.route} ${Math.round(r.firstLoadUncompressedJsBytes / KB)}KB`),
    },
    {
      label: "Shared floor, gzip JS",
      limitKB: SHARED_FLOOR_GZIP_BUDGET_KB,
      actualKB: floorGzipKB,
    },
    {
      label: "Global CSS, raw",
      limitKB: GLOBAL_CSS_RAW_BUDGET_KB,
      actualKB: Math.round(globalCssKB),
    },
  ];

  console.log(`\n${BOLD}${CYAN}First-load bundle budget${RESET}`);
  console.log(`${routes.length} routes · floor is ${floorChunks.size} shared chunks\n`);

  console.log(`  ${BOLD}Metric${RESET}${"".padEnd(28)}${"Budget".padEnd(10)}Actual`);
  console.log(`  ${"─".repeat(70)}`);

  let hasFailures = false;

  for (const budget of BUDGETS) {
    const over = budget.actualKB > budget.limitKB;
    // The budgets are derived from the current build, so "near" has to mean
    // genuinely near. At 95% every row warned and the signal was worth nothing.
    const near = !over && budget.actualKB > budget.limitKB * 0.99;
    const mark = over ? `${RED}FAIL${RESET}` : near ? `${YELLOW}WARN${RESET}` : `${GREEN}PASS${RESET}`;

    console.log(`  ${budget.label.padEnd(28)}${`${budget.limitKB} KB`.padEnd(10)}${mark} ${budget.actualKB} KB`);

    if (over) {
      hasFailures = true;
      if (budget.offenders?.length) {
        // Cap the list: if everything is over, the first few are enough to act on.
        for (const offender of budget.offenders.slice(0, 8)) {
          console.log(`        ${RED}${offender}${RESET}`);
        }
        if (budget.offenders.length > 8) {
          console.log(`        ${RED}…and ${budget.offenders.length - 8} more routes${RESET}`);
        }
      }
    }
  }

  console.log(`\n  ${BOLD}Worst five routes by gzip JS${RESET}`);
  for (const entry of routeGzip.slice(0, 5)) {
    console.log(`    ${entry.route.padEnd(30)}${entry.gzipKB} KB`);
  }

  console.log(
    `\n  ${BOLD}Global CSS${RESET} ${Math.round(globalCssKB)} KB raw / ${globalCssGzipKB} KB gzip (render-blocking on every page)\n`,
  );

  if (hasFailures) {
    fail(
      "First-load budget exceeded. The usual causes, in the order they happen:\n" +
        "  1. A barrel re-export: `@/lib/utils` and `@/hooks` are imported almost\n" +
        "     everywhere, so anything reachable from them is in every route.\n" +
        "  2. A heavy import in the root layout or a shared provider — that moves\n" +
        "     the floor, and the floor is what 70 routes pay.\n" +
        "  3. A component using 'use client' that could be a Server Component.\n" +
        "\nRun 'bun run build:analyze' to see which module pulled the weight in.",
    );
  }

  console.log(`${GREEN}${BOLD}First-load budgets pass.${RESET}\n`);
}
