#!/usr/bin/env bun
/**
 * Convergence-gated F1 mirror check: the web's vendored copies must be the
 * backend's, byte-exact — but the mirror is synced by an operator-side loop
 * that lands AFTER a backend change dispatches this gate, so a pure-lag
 * divergence is a wait, not a failure.
 *
 * The comparison itself is unchanged: compareVendored from check-vendored.ts,
 * byte-exact, both directions, no exceptions, no allowlist — against the
 * backend's LIVE origin/main (never the sync-SHA the copy was taken from;
 * pinning to it would make the gate tautological and re-admit the
 * dangling-42c2b998 class). What the convergence gate adds is verdict
 * timing:
 *
 *   - zero divergence                 -> CONVERGED (exit 0)
 *   - any only-in-web divergence      -> DIVERGED-IMMEDIATE (exit 1): web
 *     carries what backend main lacks — the dangling class; a sync loop can
 *     never fix that direction, so NEVER wait.
 *   - only-in-backend / modified      -> lag class: the backend moved and the
 *     operator-side sync has not landed yet. Poll web origin/main until the
 *     sync lands (budget --wait-seconds), re-compare, converge.
 *   - budget exhausted, still lagging -> DIVERGED-BUDGET-EXHAUSTED (exit 1):
 *     true staleness, not a race.
 *
 * Surface A (web.yml's `vendored` deploy gate) keeps the immediate form on
 * purpose — a deploy must never wait on a mirror sync. This gate stays hard:
 * green requires a real byte-exact match against live main at verdict time.
 *
 * Usage:
 *   bun scripts/check-vendored-converged.ts --backend-dir <path> --web-dir <path>
 *       [--wait-seconds <n>] [--poll-seconds <n>]
 *
 * Exit 0 = converged; exit 1 = diverged (immediate or budget-exhausted);
 * exit 2 = bad usage / the comparison basis cannot be established. The
 * machine-readable final line of stdout is exactly one of:
 *   CONVERGED | DIVERGED-IMMEDIATE | DIVERGED-BUDGET-EXHAUSTED
 */

import { compareVendored, VENDORED_DIRS, VENDORED_FILES } from "./check-vendored";
import type { Divergence, VendoredReport } from "./check-vendored";

/** Every path the gate compares, relative to each repo root. */
const COMPARED_PATHS = [...VENDORED_DIRS, ...VENDORED_FILES];

// Lefthook exports GIT_DIR/GIT_WORK_TREE into hook jobs (pre-push runs this
// suite). An inherited GIT_DIR makes `git init --bare` in a fixture cwd write
// core.bare=true into the real checkout's config instead of the fixture.
// Strip every repo-location variable from fixture children.
const GIT_LOCATION_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
] as const;

function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  return env;
}

function git(dir: string, args: string[]): { ok: boolean; out: string; err: string } {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], { env: gitEnv() });
  const decode = (out: Uint8Array | null): string => (out == null ? "" : new TextDecoder().decode(out));
  return { ok: proc.success, out: decode(proc.stdout).trim(), err: decode(proc.stderr).trim() };
}

interface Args {
  backendDir: string;
  webDir: string;
  waitSeconds: number;
  pollSeconds: number;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const number = (name: string, fallback: number): number => {
    const raw = flag(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
      console.error(`usage: ${name} must be a non-negative integer`);
      process.exit(2);
    }
    return n;
  };
  const backendDir = flag("--backend-dir");
  const webDir = flag("--web-dir");
  if (backendDir === undefined || webDir === undefined) {
    console.error(
      "usage: bun scripts/check-vendored-converged.ts --backend-dir <path> --web-dir <path> " +
        "[--wait-seconds <n>] [--poll-seconds <n>]",
    );
    process.exit(2);
  }
  return {
    backendDir,
    webDir,
    waitSeconds: number("--wait-seconds", 1800),
    pollSeconds: number("--poll-seconds", 60),
  };
}

function headOf(dir: string): string {
  const res = git(dir, ["rev-parse", "HEAD"]);
  return res.ok && res.out !== "" ? res.out : "unknown";
}

function printDivergences(divergences: Divergence[]): void {
  for (const d of divergences) {
    console.log(`  [${d.kind}] ${d.path}`);
  }
}

function printConverged(report: VendoredReport, backendTip: string, webRef: string): void {
  console.log(
    `F1 mirror gate CONVERGED: zero divergence across ${report.filesCompared} files ` +
      `(backend main ${backendTip}, web ${webRef}).`,
  );
  console.log("CONVERGED");
}

function printImmediate(report: VendoredReport): void {
  console.log(
    "F1 mirror gate FAILED (immediate): web carries file(s) the backend's origin/main does not — " +
      "the dangling class; a sync can never fix this direction:",
  );
  printDivergences(report.divergences);
  console.log("DIVERGED-IMMEDIATE");
}

function printExhausted(report: VendoredReport, backendTip: string, lastSync: string, waitSeconds: number): void {
  console.log(
    `F1 mirror gate FAILED (budget exhausted after ${waitSeconds}s): backend main ${backendTip}, ` +
      `latest web sync touching compared paths ${lastSync}, ${report.divergences.length} divergence(s) remain:`,
  );
  printDivergences(report.divergences);
  console.log("DIVERGED-BUDGET-EXHAUSTED");
}

/** Classify a comparison: converged / immediate (dangling) / lag. */
function isImmediate(divergences: Divergence[]): boolean {
  return divergences.some((d) => d.kind === "only-in-web");
}

async function main(): Promise<void> {
  const { backendDir, webDir, waitSeconds, pollSeconds } = parseArgs();

  // The comparison basis: the backend's LIVE origin/main (fetch + detach),
  // exactly the basis web.yml's `vendored` job uses — never the SHA the web
  // copy was taken from.
  const fetch = git(backendDir, ["fetch", "--quiet", "origin", "main"]);
  if (!fetch.ok) {
    console.error(`cannot fetch origin/main from ${backendDir}: ${fetch.err || fetch.out}`);
    process.exitCode = 2;
    return;
  }
  const detach = git(backendDir, ["checkout", "--quiet", "--detach", "origin/main"]);
  if (!detach.ok) {
    console.error(`cannot detach ${backendDir} to origin/main: ${detach.err || detach.out}`);
    process.exitCode = 2;
    return;
  }
  let backendTip = git(backendDir, ["rev-parse", "HEAD"]).out;

  const first = compareVendored(webDir, backendDir);
  if (first.divergences.length === 0) {
    printConverged(first, backendTip, headOf(webDir));
    process.exitCode = 0;
    return;
  }
  if (isImmediate(first.divergences)) {
    printImmediate(first);
    process.exitCode = 1;
    return;
  }

  // Lag class: the backend moved and the operator-side sync loop has not
  // landed yet. Wait in-run for the mirror to converge (budget: waitSeconds).
  // Never git clean; only fetch/checkout mechanics and the compared paths.
  const deadline = Date.now() + waitSeconds * 1000;
  console.error(
    `F1 convergence gate: ${first.divergences.length} lag divergence(s) vs backend main ` +
      `${backendTip.slice(0, 8)} — waiting for the sync loop (budget ${waitSeconds}s, poll ${pollSeconds}s)`,
  );

  const wf = git(webDir, ["fetch", "--quiet", "origin", "main"]);
  let baseline = wf.ok ? git(webDir, ["rev-parse", "origin/main"]).out : "";
  if (!wf.ok) {
    console.error(`fetch web origin/main failed (${wf.err || wf.out}); will keep retrying`);
  }

  let report = first;
  while (Date.now() < deadline) {
    await Bun.sleep(pollSeconds * 1000);
    const poll = git(webDir, ["fetch", "--quiet", "origin", "main"]);
    if (!poll.ok) {
      console.error(`fetch web origin/main failed (${poll.err || poll.out}); still waiting`);
      continue;
    }
    const tipRes = git(webDir, ["rev-parse", "origin/main"]);
    if (!tipRes.ok) continue;
    const newTip = tipRes.out;

    let touched = baseline === "";
    if (!touched) {
      if (newTip === baseline) continue;
      const diff = git(webDir, ["diff", "--name-only", `${baseline}..${newTip}`, "--", ...COMPARED_PATHS]);
      if (!diff.ok) {
        console.error(`diff ${baseline.slice(0, 8)}..${newTip.slice(0, 8)} failed; still waiting`);
        baseline = newTip;
        continue;
      }
      touched = diff.out !== "";
    }
    baseline = newTip;
    if (!touched) continue;

    // The sync loop landed (or the tip moved over compared paths): refresh
    // both sides, detach the mirror to the new tip, re-compare. checkout
    // --detach leaves untracked files alone.
    const bfetch = git(backendDir, ["fetch", "--quiet", "origin", "main"]);
    if (bfetch.ok) {
      git(backendDir, ["checkout", "--quiet", "--detach", "origin/main"]);
    }
    const wdetach = git(webDir, ["checkout", "--quiet", "--detach", newTip]);
    if (!wdetach.ok) {
      console.error(`cannot detach web to ${newTip.slice(0, 8)}: ${wdetach.err || wdetach.out}; still waiting`);
      continue;
    }
    backendTip = git(backendDir, ["rev-parse", "HEAD"]).out;
    report = compareVendored(webDir, backendDir);
    if (report.divergences.length === 0) {
      printConverged(report, backendTip, newTip);
      process.exitCode = 0;
      return;
    }
    if (isImmediate(report.divergences)) {
      printImmediate(report);
      process.exitCode = 1;
      return;
    }
    console.error(
      `re-check after web sync ${newTip.slice(0, 8)}: ${report.divergences.length} lag divergence(s) remain — still waiting`,
    );
  }

  // Budget exhausted. One final refresh so the verdict reflects the live
  // state at verdict time, not the state at the last poll.
  const bfetch = git(backendDir, ["fetch", "--quiet", "origin", "main"]);
  if (bfetch.ok) {
    git(backendDir, ["checkout", "--quiet", "--detach", "origin/main"]);
  }
  backendTip = git(backendDir, ["rev-parse", "HEAD"]).out;
  report = compareVendored(webDir, backendDir);
  if (report.divergences.length === 0) {
    printConverged(report, backendTip, headOf(webDir));
    process.exitCode = 0;
    return;
  }
  if (isImmediate(report.divergences)) {
    printImmediate(report);
    process.exitCode = 1;
    return;
  }
  const syncRes = git(webDir, ["log", "-1", "--format=%H", "origin/main", "--", ...COMPARED_PATHS]);
  const lastSync = syncRes.ok && syncRes.out !== "" ? syncRes.out : "unknown";
  printExhausted(report, backendTip, lastSync, waitSeconds);
  process.exitCode = 1;
}

if (import.meta.main) {
  await main();
}
