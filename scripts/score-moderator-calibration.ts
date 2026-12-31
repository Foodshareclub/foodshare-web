#!/usr/bin/env bun
// Score moderator calibration rounds: Cohen's kappa for every rater pair and
// each rater against the sealed gold labels.
//
// The calibration set (docs/03-features/trust-safety/calibration/
// calibration_set.json) freezes the item vocabulary and gold actions; this
// script takes a round's labels JSON — {"rater_name": {"item_id": "action"}} —
// and reports agreement so a round can be judged against the thresholds in
// docs/03-features/trust-safety/CALIBRATION.md (PASS >= 0.60, conditional
// 0.40-0.59, recalibrate < 0.40).
//
// Zero dependencies by house convention: Bun built-ins only, no packages.
//
// Usage:
//   bun scripts/score-moderator-calibration.ts <labels.json> [--set <set.json>]
//   bun scripts/score-moderator-calibration.ts --self-test
//
// The self-test proves the kappa math on hand-computed fixtures
// (scripts/__tests__/fixtures/calibration-selftest.json) before any real
// round is trusted.

import { readFileSync } from "bun:fs";
import { join } from "bun:path";

const ROOT = new URL("..", import.meta.url).pathname;
const DEFAULT_SET = join(ROOT, "docs/03-features/trust-safety/calibration/calibration_set.json");
const SELFTEST_FIXTURE = join(ROOT, "scripts/__tests__/fixtures/calibration-selftest.json");

/** The frozen resolution vocabulary (src/app/actions/reports.ts). */
const ACTIONS = ["dismissed", "warning_sent", "post_hidden", "post_removed", "user_banned"] as const;
type Action = (typeof ACTIONS)[number];

interface CalibrationItem {
  id: string;
  surface: string;
  reason_class: string;
  gold_action: Action;
}

interface CalibrationSet {
  items: CalibrationItem[];
}

/** One rater's labels: item id -> action. */
type Labels = Record<string, string>;

interface PairResult {
  nameA: string;
  nameB: string;
  n: number;
  po: number;
  pe: number;
  kappa: number | null;
  disagreements: { id: string; a: string; b: string }[];
}

/**
 * Cohen's kappa for two label vectors over the same items.
 *
 * kappa = (po - pe) / (1 - pe), where po is observed agreement and pe is
 * chance agreement from each rater's marginal category distribution. When
 * both raters use a single category (pe = 1) the statistic is undefined —
 * the caller prints "n/a" rather than inventing a value.
 */
export function cohensKappa(labelsA: string[], labelsB: string[]): { po: number; pe: number; kappa: number | null } {
  const n = labelsA.length;
  if (n === 0) return { po: 0, pe: 0, kappa: null };

  let agree = 0;
  for (let i = 0; i < n; i++) {
    if (labelsA[i] === labelsB[i]) agree++;
  }
  const po = agree / n;

  const categories = new Set([...labelsA, ...labelsB]);
  let pe = 0;
  for (const c of categories) {
    const pA = labelsA.filter((l) => l === c).length / n;
    const pB = labelsB.filter((l) => l === c).length / n;
    pe += pA * pB;
  }

  const denom = 1 - pe;
  const kappa = denom === 0 ? null : (po - pe) / denom;
  return { po, pe, kappa };
}

function fmt(x: number | null): string {
  return x === null ? "n/a" : x.toFixed(3);
}

function verdict(kappa: number | null): string {
  if (kappa === null) return "UNDEFINED";
  if (kappa >= 0.6) return "PASS";
  if (kappa >= 0.4) return "CONDITIONAL";
  return "RECALIBRATE";
}

/** Score one rater pair over their common items. */
function scorePair(nameA: string, labelsA: Labels, nameB: string, labelsB: Labels): PairResult {
  const ids = Object.keys(labelsA).filter((id) => id in labelsB);
  const disagreements: { id: string; a: string; b: string }[] = [];
  const aLabels: string[] = [];
  const bLabels: string[] = [];
  for (const id of ids) {
    aLabels.push(labelsA[id]);
    bLabels.push(labelsB[id]);
    if (labelsA[id] !== labelsB[id]) {
      disagreements.push({ id, a: labelsA[id], b: labelsB[id] });
    }
  }
  const { po, pe, kappa } = cohensKappa(aLabels, bLabels);
  return { nameA, nameB, n: ids.length, po, pe, kappa, disagreements };
}

function printPair(result: PairResult): void {
  const row = [
    result.nameA.padEnd(14),
    result.nameB.padEnd(14),
    String(result.n).padStart(4),
    fmt(result.po).padStart(7),
    fmt(result.pe).padStart(7),
    fmt(result.kappa).padStart(7),
    verdict(result.kappa).padStart(12),
  ].join("  ");
  console.log(row);
  if (result.disagreements.length > 0) {
    console.log(`  disagreements (${result.disagreements.length}):`);
    for (const d of result.disagreements) {
      console.log(`    ${d.id}: ${result.nameA}=${d.a}  ${result.nameB}=${d.b}`);
    }
  }
}

function validateLabels(rater: string, labels: Labels): void {
  for (const [id, action] of Object.entries(labels)) {
    if (!(ACTIONS as readonly string[]).includes(action)) {
      console.error(
        `error: rater "${rater}" used unknown action "${action}" on item "${id}" ` +
          `(vocabulary: ${ACTIONS.join(", ")})`,
      );
      process.exit(2);
    }
  }
}

function runSelfTest(): void {
  const fixture = JSON.parse(readFileSync(SELFTEST_FIXTURE, "utf8")) as {
    cases: {
      name: string;
      labels_a: string[];
      labels_b: string[];
      expected_po: number;
      expected_pe: number;
      expected_kappa: number | null;
      tolerance: number;
    }[];
  };

  let failures = 0;
  for (const c of fixture.cases) {
    const { po, pe, kappa } = cohensKappa(c.labels_a, c.labels_b);
    const close = (got: number | null, want: number | null): boolean => {
      if (want === null || got === null) return got === want;
      return Math.abs(got - want) <= c.tolerance;
    };
    const ok = close(po, c.expected_po) && close(pe, c.expected_pe) && close(kappa, c.expected_kappa);
    console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}  po=${fmt(po)} pe=${fmt(pe)} kappa=${fmt(kappa)}`);
    if (!ok) failures++;
  }
  if (failures > 0) {
    console.error(`self-test: ${failures} case(s) failed`);
    process.exit(1);
  }
  console.log(`self-test: ${fixture.cases.length} case(s), all passed`);
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(
      "Usage: bun scripts/score-moderator-calibration.ts <labels.json> [--set <set.json>]\n" +
        "       bun scripts/score-moderator-calibration.ts --self-test\n" +
        "\n" +
        'labels.json: {"rater_name": {"item_id": "action"}} — one entry per rater,\n' +
        "actions from the frozen vocabulary (dismissed, warning_sent, post_hidden,\n" +
        "post_removed, user_banned). Gold labels come from the calibration set.",
    );
    process.exit(args.length === 0 ? 2 : 0);
  }
  if (args[0] === "--self-test") {
    runSelfTest();
    return;
  }

  const labelsPath = args[0];
  const setFlag = args.indexOf("--set");
  const setPath = setFlag >= 0 && args[setFlag + 1] ? args[setFlag + 1] : DEFAULT_SET;

  const round = JSON.parse(readFileSync(labelsPath, "utf8")) as Record<string, Labels>;
  const set = JSON.parse(readFileSync(setPath, "utf8")) as CalibrationSet;

  const raters = Object.keys(round);
  if (raters.length === 0) {
    console.error("error: labels file contains no raters");
    process.exit(2);
  }
  for (const r of raters) validateLabels(r, round[r]);

  const gold: Labels = {};
  const knownIds = new Set<string>();
  for (const item of set.items) {
    gold[item.id] = item.gold_action;
    knownIds.add(item.id);
  }

  console.log(`calibration set: ${setPath}`);
  console.log(`items: ${set.items.length}   raters: ${raters.join(", ")}`);
  console.log("");
  console.log(
    [
      "PAIR".padEnd(29),
      "N".padStart(4),
      "PO".padStart(7),
      "PE".padStart(7),
      "KAPPA".padStart(7),
      "VERDICT".padStart(12),
    ].join("  "),
  );

  // Every rater pair.
  for (let i = 0; i < raters.length; i++) {
    for (let j = i + 1; j < raters.length; j++) {
      printPair(scorePair(raters[i], round[raters[i]], raters[j], round[raters[j]]));
    }
  }
  // Each rater against gold.
  for (const r of raters) {
    const goldSubset: Labels = {};
    for (const id of Object.keys(round[r])) {
      if (id in gold) goldSubset[id] = gold[id];
    }
    printPair(scorePair(r, round[r], "GOLD", goldSubset));
  }

  // Coverage warnings: unknown item ids, unlabeled gold items.
  for (const r of raters) {
    const unknown = Object.keys(round[r]).filter((id) => !knownIds.has(id));
    const missing = set.items.map((i) => i.id).filter((id) => !(id in round[r]));
    if (unknown.length > 0) {
      console.warn(`warning: rater "${r}" labeled unknown item(s): ${unknown.join(", ")}`);
    }
    if (missing.length > 0) {
      console.warn(`warning: rater "${r}" missed ${missing.length} item(s): ${missing.join(", ")}`);
    }
  }
}

main();
