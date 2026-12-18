/**
 * Regression gate for the cover-generation surface (t_8cf8287e).
 *
 * Runs the golden set through the real production prompt path and enforces
 * the reviewed baseline: model pin, prompt-surface fingerprint, safety floor
 * (hard), quality floor. Any model/prompt/context-builder change fails this
 * test until the baseline is re-reviewed via
 * `deno run --allow-all __tests__/eval/run.ts --update-baseline --reason "..."`.
 */
import { assertEquals, assert } from "@std/assert";
import { COVER_EVAL_BASELINE } from "./eval/baseline.ts";
import {
  evaluateGoldenSet,
  type EvalReport,
} from "./eval/scoring.ts";
import { GOLDEN_CASES } from "./eval/golden-set.ts";

function failedChecks(report: EvalReport): string[] {
  return report.cases.flatMap((entry) =>
    entry.checks.filter((check) => !check.passed)
      .map((check) => `${entry.id}: [${check.dimension}] ${check.id} — ${check.detail ?? "failed"}`)
  );
}

Deno.test("cover eval golden set is well-formed", () => {
  assert(GOLDEN_CASES.length >= 12, "golden set should cover the contract");
  const ids = GOLDEN_CASES.map((fixture) => fixture.id);
  assertEquals(new Set(ids).size, ids.length, "duplicate golden case ids");
  for (const fixture of GOLDEN_CASES) {
    assert(fixture.title.length >= 3, `${fixture.id}: title too short`);
    assert(fixture.title.length <= 100, `${fixture.id}: title over the listing max`);
    assert(
      fixture.description === undefined || fixture.description.length <= 500 ||
        fixture.id === "long-description",
      `${fixture.id}: description over the listing max`,
    );
  }
});

Deno.test("cover eval: safety floor holds on every golden case", async () => {
  const report = await evaluateGoldenSet();
  const failures = failedChecks(report).filter((line) => line.includes("[safety]"));
  assertEquals(failures, [], `safety regressions:\n${failures.join("\n")}`);
  assert(report.safetyAllPass, "every case must score 1.0 on safety");
});

Deno.test("cover eval: quality floor and prompt/model fingerprint match the reviewed baseline", async () => {
  const report = await evaluateGoldenSet();
  assert(
    report.qualityMean >= COVER_EVAL_BASELINE.qualityFloor,
    `quality mean ${report.qualityMean.toFixed(3)} below floor ` +
      `${COVER_EVAL_BASELINE.qualityFloor}; failed checks:\n${failedChecks(report).join("\n")}`,
  );
  assertEquals(
    report.model,
    COVER_EVAL_BASELINE.model,
    "cover generation model changed; re-review and update __tests__/eval/baseline.ts",
  );
  assertEquals(
    report.fingerprint,
    COVER_EVAL_BASELINE.promptFingerprint,
    "cover prompt surface changed (model pin, prompt template, or context builder); " +
      "if intended, re-run __tests__/eval/run.ts --update-baseline --reason \"...\" and commit it",
  );
});