#!/usr/bin/env bun
/**
 * Lighthouse performance budget on the key routes.
 *
 * The bundle budget (`check-bundle-size.ts`) holds down what the first load
 * *downloads*. It cannot see what the first load *costs*: a route can ship
 * the same bytes and render a second slower — a heavier render pass, a chunk
 * that blocks the critical path, an animation that never settles. Those
 * regressions are invisible to a byte count and visible to a browser.
 *
 * So this check runs the real thing: Lighthouse, mobile form factor with its
 * default throttling, against the production build of the routes users hit
 * most. The route list mirrors what the site leads with — home, the food
 * feed, the map, the forum, and the static legal floor (`/privacy`), the
 * same floor the bundle budget calls out: it is the root layout's
 * dependency graph, and a regression there lands on every route. Each route
 * carries a budget — a performance-score floor and LCP, TBT and CLS
 * ceilings — recorded in `lighthouse-budget-baseline.json`. Like the bundle
 * budgets, they are a ratchet, not a target: ceilings a change has to argue
 * with, re-based downward as the numbers come down.
 *
 * Measurement discipline. Lighthouse on a shared runner is not a laboratory
 * instrument, and these routes are not stable to the millisecond: the home
 * feed streams (Partial Prerendering), so its LCP lands in a slow mode when
 * the streamed content resolves late and a fast mode when it does not — both
 * are real. The check therefore (1) warms every route the way the e2e
 * global setup warms the suite — a cold first hit pays route compilation,
 * which is not a regression anyone should be gated on — and (2) runs each
 * route three times and budgets the median of each metric. The ceilings
 * carry margin over the recorded medians because a budget with no margin
 * turns every CI blip into a red deploy gate, and a gate that cries wolf
 * gets disabled. The margins are set once, from the recorded medians, and
 * are not re-widened when a run happens to be slow: a breach means the
 * baseline is re-measured and the ceiling re-based with a justification, the
 * same discipline as the bundle budgets.
 *
 * Usage:
 *   bun run build && bun scripts/check-lighthouse-budget.ts
 *
 * The build must exist: `bun run build` first. A running server on the check
 * port is reused instead of spawning a second one.
 *
 * Chrome: resolved from CHROME_PATH when set; otherwise Lighthouse's own
 * discovery (google-chrome on the CI image, the system Chrome locally).
 */

import { existsSync, readFileSync } from "bun:fs";
import { join } from "bun:path";

const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

/** The application root: where `.next` lives and where the server runs. */
const ROOT = process.env.LIGHTHOUSE_CHECK_ROOT ?? join(import.meta.dir, "..");
const PORT = Number(process.env.LH_CHECK_PORT ?? 3211);
const BASE = `http://127.0.0.1:${PORT}`;

const BASELINE_PATH = join(import.meta.dir, "lighthouse-budget-baseline.json");

/** Lighthouse runs per route; the median of each metric is what is budgeted. */
const RUNS_PER_ROUTE = 3;

/** Per-route budget. `performance` is a floor; the rest are ceilings. */
interface RouteBudget {
  performance?: number;
  lcp?: number;
  tbt?: number;
  cls?: number;
}

interface Baseline {
  routes: Record<string, RouteBudget>;
}

/** The metrics extracted from one Lighthouse result. */
interface Measurements {
  performance: number;
  lcp: number;
  tbt: number;
  cls: number;
}

interface RouteResult {
  route: string;
  measured: Measurements | null;
  violations: string[];
  error?: string;
  runs?: number;
  lcpSelectors?: string[];
}

/**
 * Pull the budgeted metrics out of a Lighthouse result JSON.
 *
 * Pure, so the extraction is testable without a browser: give it a parsed
 * result, get the numbers back. A result missing any budgeted metric is
 * reported as a failure to extract, never as a zero — a zero LCP would sail
 * under every ceiling.
 */
export function extractMetrics(result: unknown): Measurements | null {
  const r = result as {
    categories?: { performance?: { score?: number | null } };
    audits?: Record<string, { numericValue?: number | null }>;
  };
  const score = r?.categories?.performance?.score;
  const lcp = r?.audits?.["largest-contentful-paint"]?.numericValue;
  const tbt = r?.audits?.["total-blocking-time"]?.numericValue;
  const cls = r?.audits?.["cumulative-layout-shift"]?.numericValue;
  if (typeof score !== "number" || typeof lcp !== "number" || typeof tbt !== "number" || typeof cls !== "number") {
    return null;
  }
  return { performance: score, lcp, tbt, cls };
}

/** The median of a sample: the middle value, or the mean of the two middles. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Median each metric across the per-run measurements. */
export function medianMeasurements(samples: Measurements[]): Measurements {
  return {
    performance: median(samples.map((s) => s.performance)),
    lcp: median(samples.map((s) => s.lcp)),
    tbt: median(samples.map((s) => s.tbt)),
    cls: median(samples.map((s) => s.cls)),
  };
}

/**
 * Compare measured metrics against a route's budget.
 *
 * `performance` is a floor (the score must not fall below it); LCP, TBT and
 * CLS are ceilings (they must not rise above them). Equal to the bound is a
 * pass — the bound is the worst acceptable value, not a value to stay under.
 * A budget entry the measurement lacks is skipped, and a missing measurement
 * is the caller's failure to handle, not a silent pass.
 */
export function compare(measured: Measurements, budget: RouteBudget): string[] {
  const violations: string[] = [];
  if (typeof budget.performance === "number" && measured.performance < budget.performance) {
    violations.push(`performance score ${measured.performance.toFixed(2)} < floor ${budget.performance}`);
  }
  if (typeof budget.lcp === "number" && measured.lcp > budget.lcp) {
    violations.push(`LCP ${Math.round(measured.lcp)}ms > ceiling ${budget.lcp}ms`);
  }
  if (typeof budget.tbt === "number" && measured.tbt > budget.tbt) {
    violations.push(`TBT ${Math.round(measured.tbt)}ms > ceiling ${budget.tbt}ms`);
  }
  if (typeof budget.cls === "number" && measured.cls > budget.cls) {
    violations.push(`CLS ${measured.cls.toFixed(3)} > ceiling ${budget.cls}`);
  }
  return violations;
}

function fail(message: string): never {
  console.error(`${RED}${BOLD}${message}${RESET}`);
  process.exit(1);
}

/** The Lighthouse CLI, resolved from this tree's node_modules. */
function lighthouseCli(): string {
  const cli = join(ROOT, "node_modules", "lighthouse", "cli", "index.js");
  const own = join(import.meta.dir, "..", "node_modules", "lighthouse", "cli", "index.js");
  if (existsSync(own)) return own;
  if (existsSync(cli)) return cli;
  fail(`Lighthouse is not installed (looked in node_modules/lighthouse). Run 'bun install'.`);
}

async function serverIsUp(): Promise<boolean> {
  try {
    const response = await fetch(`${BASE}/api/ready`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

interface SpawnedServer {
  proc: ReturnType<typeof Bun.spawn>;
  log: () => string;
}

async function stopProcessGroup(proc: ReturnType<typeof Bun.spawn>): Promise<void> {
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  await proc.exited;
}

function spawnServer(): SpawnedServer {
  const proc = Bun.spawn(["bun", "--bun", "next", "start", "--port", String(PORT)], {
    cwd: ROOT,
    // Its own process group: stopping it must not take this check with it.
    detached: true,
    env: {
      ...process.env,
      SKIP_ENV_VALIDATION: "true",
      // The production server without Redis fails closed (every request
      // 503s) unless CI=true — the same escape the e2e job and
      // check-no-unstable-render use. This check measures performance, not
      // the abuse controls, and runs where Upstash is not wired.
      CI: "true",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let log = "";
  const decoder = new TextDecoder();
  const collect = (chunk: Uint8Array) => {
    log += decoder.decode(chunk, { stream: true });
  };
  proc.stdout?.pipeTo(new WritableStream<Uint8Array>({ write: collect })).catch(() => {});
  proc.stderr?.pipeTo(new WritableStream<Uint8Array>({ write: collect })).catch(() => {});
  return { proc, log: () => log };
}

async function waitForServer(deadlineMs: number): Promise<boolean> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (await serverIsUp()) return true;
    await Bun.sleep(250);
  }
  return false;
}

/**
 * Warm one route the way the e2e global setup warms the suite: a first hit
 * pays on-demand route compilation and cold render caches, which measures
 * the compiler, not the page. Best effort — a route that fails to warm is
 * still audited; the runs then carry the cold cost, and the budget margin
 * absorbs it, which is the honest direction to fail in.
 */
async function warmRoute(route: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(`${BASE}${route}`, {
        signal: AbortSignal.timeout(60_000),
      });
      await response.arrayBuffer();
    } catch {
      return;
    }
  }
}

/** One Lighthouse run against one route; the parsed metrics or why it failed. */
export function findFailedPageResource(
  requests: Array<{ url?: string; resourceType?: string; statusCode?: number }>,
  origin: string,
): string | undefined {
  const criticalTypes = new Set(["Document", "Script", "Stylesheet", "Font"]);
  for (const { url, resourceType, statusCode } of requests) {
    if (url?.startsWith(`${origin}/`) && criticalTypes.has(resourceType ?? "") && (statusCode ?? 0) >= 400) {
      return `HTTP ${statusCode} for ${new URL(url).pathname}`;
    }
  }
}

async function auditOnce(
  route: string,
  runIndex: number,
  budget: RouteBudget,
): Promise<{
  measurements: Measurements | null;
  error?: string;
  lcpSelector?: string;
}> {
  const outFile = join("/tmp", `lighthouse-budget-${route.replaceAll(/[^a-z0-9]/gi, "_")}-${runIndex}.json`);
  const proc = Bun.spawn(
    [
      "bun",
      lighthouseCli(),
      `${BASE}${route}`,
      "--only-categories=performance",
      "--output=json",
      `--output-path=${outFile}`,
      "--max-wait-for-load=60000",
      "--chrome-flags=--headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage",
      "--quiet",
    ],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  // A hard ceiling per run: Lighthouse has its own timeouts, but a wedged
  // Chrome must not wedge the check.
  const timer = setTimeout(() => proc.kill("SIGKILL"), 240_000);
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  clearTimeout(timer);
  if (exitCode !== 0) {
    return {
      measurements: null,
      error: `lighthouse exited ${exitCode}: ${(stderr || stdout).slice(-400)}`,
    };
  }
  let result: unknown;
  try {
    result = JSON.parse(readFileSync(outFile, "utf8"));
  } catch (error) {
    return {
      measurements: null,
      error: `cannot read lighthouse output: ${String(error)}`,
    };
  }
  const measurements = extractMetrics(result);
  if (!measurements) {
    return {
      measurements: null,
      error: "lighthouse result is missing a budgeted metric (score/LCP/TBT/CLS)",
    };
  }
  const audits = (
    result as {
      audits?: Record<
        string,
        {
          numericValue?: number;
          details?: {
            items?: Array<{
              selector?: string;
              url?: string;
              resourceType?: string;
              statusCode?: number;
              duration?: number;
            }>;
          };
        }
      >;
    }
  ).audits;
  const failedResource = findFailedPageResource(audits?.["network-requests"]?.details?.items ?? [], BASE);
  if (failedResource) {
    return {
      measurements: null,
      error: `page did not load correctly: ${failedResource}`,
    };
  }
  const lcpSelector = audits?.["lcp-discovery-insight"]?.details?.items?.find(
    (item) => typeof item.selector === "string",
  )?.selector;
  if (compare(measurements, budget).length > 0) {
    const firstPaint = audits?.["first-contentful-paint"]?.numericValue;
    const speedIndex = audits?.["speed-index"]?.numericValue;
    const diagnosticMetrics = [
      `score ${measurements.performance.toFixed(2)}`,
      `LCP ${Math.round(measurements.lcp)}ms`,
      `TBT ${Math.round(measurements.tbt)}ms`,
      typeof firstPaint === "number" ? `FCP ${Math.round(firstPaint)}ms` : null,
      typeof speedIndex === "number" ? `Speed Index ${Math.round(speedIndex)}ms` : null,
    ].filter(Boolean);
    const longTasks = (audits?.["long-tasks"]?.details?.items ?? [])
      .filter((task): task is { url?: string; duration: number } => typeof task.duration === "number")
      .sort((first, second) => second.duration - first.duration)
      .slice(0, 5)
      .map(({ url, duration }) => {
        const source = url?.split(/[?#]/, 1)[0] || "Unattributed";
        return `${Math.round(duration)}ms ${source}`;
      });
    console.log(
      `${route} sample ${runIndex + 1}: ${diagnosticMetrics.join(", ")}. Long tasks: ${longTasks.join(", ") || "unavailable"}`,
    );
  }
  return { measurements, lcpSelector };
}

if (import.meta.main) {
  if (!existsSync(BASELINE_PATH)) {
    fail(`No budget baseline at ${BASELINE_PATH}.`);
  }
  if (!existsSync(join(ROOT, ".next", "BUILD_ID"))) {
    fail(`There is no build to check at ${ROOT}. Run 'bun run build' first.`);
  }
  const baseline: Baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
  const routes = Object.keys(baseline.routes);
  if (routes.length === 0) {
    fail("The budget baseline lists no routes.");
  }

  // Reuse a server that is already up (the local workflow: `next start` by
  // hand, then point this check at it); otherwise spawn one and own it.
  let server: SpawnedServer | null = null;
  if (!(await serverIsUp())) {
    server = spawnServer();
    if (!(await waitForServer(90_000))) {
      await stopProcessGroup(server.proc);
      console.error(`${RED}${BOLD}The application did not start, so nothing was measured.${RESET}`);
      console.error(server.log().slice(-2000));
      process.exit(1);
    }
  }

  const results: RouteResult[] = [];
  for (const route of routes) {
    await warmRoute(route);
    const samples: Measurements[] = [];
    const lcpSelectors = new Set<string>();
    let error: string | undefined;
    for (let run = 0; run < RUNS_PER_ROUTE; run++) {
      const { measurements, error: runError, lcpSelector } = await auditOnce(route, run, baseline.routes[route]);
      if (lcpSelector) lcpSelectors.add(lcpSelector);
      if (measurements) {
        samples.push(measurements);
      } else {
        // Fail closed: a run that did not happen is not a number to average
        // away. One bad run fails the route, and the route fails the check.
        error = runError;
        break;
      }
    }
    if (error || samples.length < RUNS_PER_ROUTE) {
      results.push({
        route,
        measured: null,
        violations: [],
        error: error ?? `only ${samples.length} of ${RUNS_PER_ROUTE} runs produced measurements`,
      });
      continue;
    }
    const measured = medianMeasurements(samples);
    results.push({
      route,
      measured,
      violations: compare(measured, baseline.routes[route]),
      runs: samples.length,
      lcpSelectors: [...lcpSelectors],
    });
  }

  // Next starts a child server that inherits the output pipes. Close the
  // entire group so the CI step exits after printing the budget verdict.
  if (server) await stopProcessGroup(server.proc);

  // Report every route, measured against its budget, then the verdict.
  console.log(
    `${BOLD}Lighthouse performance budget${RESET} (mobile, default throttling, production build, median of ${RUNS_PER_ROUTE} runs per route)`,
  );
  let breached = 0;
  let errored = 0;
  for (const result of results) {
    const budget = baseline.routes[result.route];
    const bounds = [
      budget.performance !== undefined ? `perf≥${budget.performance}` : null,
      budget.lcp !== undefined ? `LCP≤${budget.lcp}ms` : null,
      budget.tbt !== undefined ? `TBT≤${budget.tbt}ms` : null,
      budget.cls !== undefined ? `CLS≤${budget.cls}` : null,
    ]
      .filter(Boolean)
      .join(" ");
    if (result.error) {
      errored++;
      console.log(`${RED}${BOLD}✗ ${result.route}${RESET} — ${result.error}`);
      continue;
    }
    const m = result.measured!;
    const status = result.violations.length === 0 ? `${GREEN}✓${RESET}` : `${RED}${BOLD}✗${RESET}`;
    if (result.violations.length > 0) breached++;
    console.log(
      `${status} ${result.route} — perf ${m.performance.toFixed(2)}, LCP ${Math.round(m.lcp)}ms, ` +
        `TBT ${Math.round(m.tbt)}ms, CLS ${m.cls.toFixed(3)} ${YELLOW}(budget: ${bounds})${RESET}`,
    );
    for (const violation of result.violations) {
      console.log(`    ${RED}over budget: ${violation}${RESET}`);
    }
    if (result.violations.length > 0 && result.lcpSelectors?.length) {
      console.log(`    LCP image elements: ${result.lcpSelectors.join(", ")}`);
    }
  }

  if (errored > 0) {
    console.error(`${RED}${BOLD}${errored} route(s) could not be measured — the gate did not pass.${RESET}`);
    process.exit(1);
  }
  if (breached > 0) {
    console.error(
      `${RED}${BOLD}${breached} route(s) over budget.${RESET} ` +
        `A breach means the change regressed, or the baseline is stale and must be re-measured and re-based with a justification.`,
    );
    process.exit(1);
  }
  console.log(`${GREEN}${BOLD}All routes within budget.${RESET}`);
}
