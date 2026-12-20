#!/usr/bin/env bun
// Enforce the flake quarantine registry (docs/FLAKE_QUARANTINE.json).
// Policy: docs/FLAKE_QUARANTINE_POLICY.md — the LOAD_CI_POLICY §4 precedent,
// applied at the test level.
//
// The registry row is the tracking + expiry mechanism; the test-level skip
// marker is the enforcement mechanism. This checker makes both CI-enforceable:
//
//   1. Registry schema — every entry carries test/quarantined/reason/card/
//      expiry, and expiry sits at most MAX_QUARANTINE_DAYS (14) days after the
//      quarantine date.
//   2. Expired entries — today (UTC) past expiry fails the job.
//   3. Quarantined tests stay skipped — with --junit <path> (or --enforce), a
//      registry id that appears in the JUnit report as failed, or as ran
//      without a <skipped/> marker, fails the job.
//
// Modes:
//   bun scripts/check-flake-quarantine.ts                 registry check only
//   bun scripts/check-flake-quarantine.ts --junit <path>  + cross-check a
//                                                         report the lane produced
//   bun scripts/check-flake-quarantine.ts --enforce       registry check + run
//                                                         the quarantined ids
//                                                         (file-path ids as bun
//                                                         positional filters,
//                                                         test-name ids via
//                                                         --test-name-pattern)
//                                                         and cross-check; an id
//                                                         that matches no test
//                                                         is stale and fails
//   --scope <path>     restrict the --enforce name run to this corpus (the
//                      lane's own scan scope; e.g. web passes src/)
//   --markdown <path>  write the review table (weekly review artifact)
//
// Exit 0 clean, 1 on any violation.

import { existsSync, readFileSync, unlinkSync, writeFileSync } from "bun:fs";
import { join } from "bun:path";

const ROOT = new URL("..", import.meta.url).pathname;
const REGISTRY_PATH = join(ROOT, "docs", "FLAKE_QUARANTINE.json");
const MAX_QUARANTINE_DAYS = 14;
const DAY_MS = 86_400_000;

interface QuarantineEntry {
  test: string;
  quarantined: string;
  reason: string;
  card: string;
  expiry: string;
}

function utcDay(iso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const t = Date.parse(iso + "T00:00:00Z");
  return Number.isFinite(t) ? t : null;
}

function todayUtc(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

interface JunitCase {
  name: string;
  file: string;
  failed: boolean;
  skipped: boolean;
}

/**
 * Minimal JUnit XML reader for the controlled formats this repo's runners
 * emit (bun `--reporter=junit`, deno `--junit-path`): one <testcase> element
 * per test, <failure> child on failure, <skipped/> child when ignored.
 */
function parseJunit(xml: string): JunitCase[] {
  const cases: JunitCase[] = [];
  for (const block of xml.split(/<testcase\b/).slice(1)) {
    const head = block.slice(0, block.indexOf(">") + 1);
    const name = /name="([^"]*)"/.exec(head)?.[1] ?? "";
    // bun emits BOTH `classname` (the describe path, or "" for top-level tests)
    // and `file`; deno emits only `classname` (the module path). Prefer a
    // non-empty `file`, fall back to `classname` — a combined regex matches
    // bun's empty classname before the file attr (false STALE on file ids).
    const fileAttr = /\bfile="([^"]*)"/.exec(head)?.[1];
    const classAttr = /\bclassname="([^"]*)"/.exec(head)?.[1];
    const file = fileAttr && fileAttr.length > 0 ? fileAttr : (classAttr ?? "");
    cases.push({
      name,
      file: file.replace(/^\.\//, ""),
      failed: /<failure[\s>]/.test(block),
      skipped: /<skipped[\s/>]/.test(block),
    });
  }
  return cases;
}

function loadRegistry(): { entries: QuarantineEntry[]; violations: string[] } {
  const violations: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));
  } catch (err) {
    return { entries: [], violations: [`registry unreadable or invalid JSON: ${String(err)}`] };
  }
  const entries = (raw as { entries?: unknown })?.entries;
  if (!Array.isArray(entries)) {
    return { entries: [], violations: ["registry shape: `entries` must be an array"] };
  }
  const today = todayUtc();
  const clean: QuarantineEntry[] = [];
  entries.forEach((e: unknown, i: number) => {
    const row = e as Partial<QuarantineEntry>;
    const missing = (["test", "quarantined", "reason", "card", "expiry"] as const).filter(
      (k) => typeof row[k] !== "string" || (row[k] as string).trim() === "",
    );
    if (missing.length > 0) {
      violations.push(`entry ${i}: missing/empty field(s): ${missing.join(", ")}`);
      return;
    }
    const q = utcDay(row.quarantined as string);
    const x = utcDay(row.expiry as string);
    if (q === null || x === null) {
      violations.push(`entry ${i} (${row.test}): dates must be YYYY-MM-DD`);
      return;
    }
    if (x < q) violations.push(`entry ${i} (${row.test}): expiry before quarantine date`);
    if (x - q > MAX_QUARANTINE_DAYS * DAY_MS) {
      violations.push(`entry ${i} (${row.test}): expiry exceeds the ${MAX_QUARANTINE_DAYS}-day max quarantine`);
    }
    if (today > x) {
      violations.push(
        `EXPIRED: ${row.test} (quarantined ${row.quarantined}, expiry ${row.expiry}) — ` +
          `root-cause it, re-base it, or retire it (policy §5)`,
      );
    }
    clean.push(row as QuarantineEntry);
  });
  return { entries: clean, violations };
}

function matchesCase(entry: string, c: JunitCase): boolean {
  if (c.name === entry) return true;
  return c.file === entry || c.file.endsWith("/" + entry) || entry.endsWith("/" + c.file);
}

function crossCheck(entries: QuarantineEntry[], cases: JunitCase[], strictFound: boolean, violations: string[]): void {
  for (const e of entries) {
    const matches = cases.filter((c) => matchesCase(e.test, c));
    if (matches.length === 0) {
      if (strictFound) {
        violations.push(
          `STALE: ${e.test} matched no test in the report — the test is gone or renamed; ` +
            `remove the registry row (policy §3)`,
        );
      }
      continue;
    }
    for (const m of matches) {
      if (m.failed) {
        violations.push(
          `QUARANTINED TEST FAILED: ${e.test} appears in the report as failed — a quarantined ` +
            `test must be skipped (policy §2)`,
        );
      } else if (!m.skipped) {
        violations.push(
          `QUARANTINED TEST RAN: ${e.test} ran without a skip marker — add the test-level skip ` +
            `or remove the registry row (policy §2/§3)`,
        );
      }
    }
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function runBunJunit(args: string[], tag: string, violations: string[]): Promise<JunitCase[]> {
  const tmp = join(ROOT, `flake-quarantine-junit-${process.pid}-${tag}.xml`);
  const proc = Bun.spawn(["bun", "test", "--retry=1", "--reporter=junit", "--reporter-outfile", tmp, ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const rc = await proc.exited;
  if (rc !== 0) {
    // A quarantined test failed, or a filter matched nothing: surface the
    // runner output so the failure is legible, then let the cross-check fail.
    console.log(out);
    if (err) console.log(err);
  }
  if (!existsSync(tmp)) {
    violations.push(`--enforce: the junit report was not written (${tag} run)`);
    return [];
  }
  const cases = parseJunit(readFileSync(tmp, "utf8"));
  unlinkSync(tmp);
  return cases;
}

async function runEnforce(
  entries: QuarantineEntry[],
  scope: string | undefined,
  violations: string[],
): Promise<JunitCase[]> {
  // bun 1.4.5 positional filters match FILE PATHS, not test names; test-name ids
  // go through --test-name-pattern instead (policy §2 id forms). An id that
  // exists as a repo-relative file is a file-path id. --scope restricts the
  // name run to the lane's corpus (web: src/) so non-lane trees are not loaded.
  const filePaths = entries.map((e) => e.test).filter((t) => existsSync(join(ROOT, t)));
  const testNames = entries.map((e) => e.test).filter((t) => !existsSync(join(ROOT, t)));
  const cases: JunitCase[] = [];
  if (filePaths.length > 0) cases.push(...(await runBunJunit(filePaths, "files", violations)));
  if (testNames.length > 0) {
    const pattern = testNames.map(escapeRegExp).join("|");
    const args = [...(scope ? [scope] : []), "--test-name-pattern", pattern];
    cases.push(...(await runBunJunit(args, "names", violations)));
  }
  return cases;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const junitIdx = argv.indexOf("--junit");
  const junitPath = junitIdx >= 0 ? argv[junitIdx + 1] : undefined;
  const enforce = argv.includes("--enforce");
  const scopeIdx = argv.indexOf("--scope");
  const scope = scopeIdx >= 0 ? argv[scopeIdx + 1] : undefined;
  const mdIdx = argv.indexOf("--markdown");
  const mdPath = mdIdx >= 0 ? argv[mdIdx + 1] : undefined;

  const { entries, violations } = loadRegistry();
  const today = todayUtc();

  let cases: JunitCase[] | undefined;
  if (junitPath) {
    if (!existsSync(junitPath)) {
      violations.push(`--junit report not found: ${junitPath}`);
    } else {
      cases = parseJunit(readFileSync(junitPath, "utf8"));
    }
  }
  if (enforce && entries.length > 0) {
    cases = await runEnforce(entries, scope, violations);
  }
  if (cases) crossCheck(entries, cases, enforce, violations);

  const rows = entries.map((e) => {
    const age = Math.floor((today - (utcDay(e.quarantined) ?? today)) / DAY_MS);
    return { ...e, age, status: today > (utcDay(e.expiry) ?? 0) ? "EXPIRED" : "ok" };
  });

  console.log(`Flake quarantine registry — ${entries.length} ${entries.length === 1 ? "entry" : "entries"}`);
  if (rows.length === 0) {
    console.log("(registry empty — no quarantined tests)");
  } else {
    console.log(
      ["TEST", "QUARANTINED", "AGE_D", "EXPIRY", "STATUS"].map((h, i) => h.padEnd([40, 12, 6, 12, 8][i])).join(""),
    );
    for (const r of rows) {
      console.log(
        [r.test, r.quarantined, String(r.age), r.expiry, r.status]
          .map((v, i) => v.padEnd([40, 12, 6, 12, 8][i]))
          .join(""),
      );
    }
  }

  if (mdPath) {
    const stamp = new Date(today).toISOString().slice(0, 10);
    const lines = [
      `# Flake quarantine review — ${stamp} (UTC)`,
      "",
      "Registry: docs/FLAKE_QUARANTINE.json — policy: docs/FLAKE_QUARANTINE_POLICY.md",
      "",
    ];
    if (rows.length === 0) {
      lines.push("No quarantined tests.", "");
    } else {
      lines.push(
        "| Test | Quarantined | Age (d) | Expiry | Status |",
        "|------|-------------|---------|--------|--------|",
      );
      for (const r of rows) {
        lines.push(`| \`${r.test}\` | ${r.quarantined} | ${r.age} | ${r.expiry} | ${r.status} |`);
      }
      lines.push("");
    }
    writeFileSync(mdPath, lines.join("\n"));
    console.log(`Markdown review written to ${mdPath}`);
  }

  if (violations.length > 0) {
    console.error("\nFlake quarantine violations:");
    for (const v of violations) console.error(`  - ${v}`);
    return 1;
  }
  console.log(
    entries.length === 0
      ? "Flake quarantine registry: clean (0 entries)."
      : `Flake quarantine registry: clean (${entries.length} ${entries.length === 1 ? "entry" : "entries"}, none expired).`,
  );
  return 0;
}

process.exit(await main());
