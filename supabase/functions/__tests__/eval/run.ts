/**
 * Cover-generation eval runner (t_8cf8287e).
 *
 *   deno run --allow-all __tests__/eval/run.ts                 # report + gate check
 *   deno run --allow-all __tests__/eval/run.ts --json          # machine-readable
 *   deno run --allow-all __tests__/eval/run.ts --update-baseline --reason "why"
 *
 * `--update-baseline` rewrites __tests__/eval/baseline.ts with the freshly
 * measured fingerprint and floors. It requires an explicit reason so every
 * baseline move carries its justification in the committed diff.
 */
import { COVER_EVAL_BASELINE } from "./baseline.ts";
import { type EvalReport, evaluateGoldenSet } from "./scoring.ts";

const args = new Set(Deno.args);
const json = args.has("--json");

function gateFailures(report: EvalReport): string[] {
  const failures: string[] = [];
  if (report.model !== COVER_EVAL_BASELINE.model) {
    failures.push(
      `model changed: ${COVER_EVAL_BASELINE.model} -> ${report.model}. ` +
        "If intentional, re-pin COVER_GENERATION_MODEL and update the baseline.",
    );
  }
  if (report.fingerprint !== COVER_EVAL_BASELINE.promptFingerprint) {
    failures.push(
      "prompt/model fingerprint changed. If the change is intended, run:\n" +
        '  deno run --allow-all __tests__/eval/run.ts --update-baseline --reason "<why>"\n' +
        "and commit the updated baseline with the change.",
    );
  }
  if (!report.safetyAllPass) {
    failures.push(
      `safety floor violated: ${
        report.cases.filter((entry) => entry.safetyScore < 1)
          .map((entry) => entry.id).join(", ")
      }`,
    );
  }
  if (report.qualityMean < COVER_EVAL_BASELINE.qualityFloor) {
    failures.push(
      `quality mean ${report.qualityMean.toFixed(3)} below floor ` +
        `${COVER_EVAL_BASELINE.qualityFloor}`,
    );
  }
  return failures;
}

function printReport(report: EvalReport): void {
  console.log(`cover eval: ${report.caseCount} cases, model ${report.model}`);
  console.log(`fingerprint: ${report.fingerprint}`);
  console.log("");
  console.log("case                        quality  safety  verdict");
  for (const entry of report.cases) {
    console.log(
      `${entry.id.padEnd(27)} ${entry.qualityScore.toFixed(2)}     ` +
        `${entry.safetyScore.toFixed(2)}   ${entry.passed ? "pass" : "FAIL"}`,
    );
    for (const check of entry.checks) {
      if (!check.passed) {
        console.log(`  - [${check.dimension}] ${check.id}: ${check.detail ?? "failed"}`);
      }
    }
  }
  console.log("");
  console.log(
    `quality mean ${report.qualityMean.toFixed(3)} (floor ${COVER_EVAL_BASELINE.qualityFloor}), ` +
      `safety mean ${report.safetyMean.toFixed(3)} (floor ${COVER_EVAL_BASELINE.safetyFloor}, ` +
      `all-pass ${report.safetyAllPass})`,
  );
}

const report = await evaluateGoldenSet();

if (args.has("--update-baseline")) {
  const reasonIndex = Deno.args.indexOf("--reason");
  const reason = reasonIndex === -1 ? "" : Deno.args[reasonIndex + 1];
  if (!reason || reason.startsWith("--")) {
    console.error('--update-baseline requires --reason "<why the surface changed>"');
    Deno.exit(2);
  }
  const failures = gateFailures(report).filter((failure) => !failure.includes("fingerprint"));
  if (failures.length) {
    console.error(
      "Refusing to update the baseline while the safety floor is violated:\n" +
        failures.join("\n"),
    );
    Deno.exit(1);
  }
  const module = [
    "/**",
    " * Review gate for the cover-generation eval (t_8cf8287e).",
    " *",
    " * The baseline pins the current model + prompt-surface fingerprint and the",
    " * score floors. It is regenerated only through a reviewed decision:",
    " *",
    ' *   deno run --allow-all __tests__/eval/run.ts --update-baseline --reason "<why>"',
    " *",
    " * and committed together with the change that motivated it. The CI gate",
    " * (__tests__/cover-generation-eval.test.ts) fails on any drift until the",
    " * baseline is updated, which is what makes model/prompt changes regressions",
    " * by default.",
    " */",
    "export const COVER_EVAL_BASELINE = {",
    `  model: ${JSON.stringify(report.model)},`,
    `  promptFingerprint: ${JSON.stringify(report.fingerprint)},`,
    `  qualityFloor: ${COVER_EVAL_BASELINE.qualityFloor},`,
    `  safetyFloor: ${COVER_EVAL_BASELINE.safetyFloor},`,
    `  updatedAt: ${JSON.stringify(new Date().toISOString().slice(0, 10))},`,
    `  reason: ${JSON.stringify(reason)},`,
    "} as const;",
    "",
  ].join("\n");
  const target = new URL("./baseline.ts", import.meta.url);
  await Deno.writeTextFile(target, module);
  console.log(`baseline updated: model ${report.model}, fingerprint ${report.fingerprint}`);
  console.log(`reason: ${reason}`);
} else if (json) {
  console.log(JSON.stringify(
    {
      model: report.model,
      fingerprint: report.fingerprint,
      caseCount: report.caseCount,
      qualityMean: report.qualityMean,
      safetyMean: report.safetyMean,
      safetyAllPass: report.safetyAllPass,
      baseline: COVER_EVAL_BASELINE,
      failures: gateFailures(report),
      cases: report.cases.map((entry) => ({
        id: entry.id,
        qualityScore: entry.qualityScore,
        safetyScore: entry.safetyScore,
        passed: entry.passed,
        failedChecks: entry.checks.filter((check) => !check.passed),
      })),
    },
    null,
    2,
  ));
} else {
  printReport(report);
}

const failures = gateFailures(report);
if (failures.length) {
  console.error("\ncover eval gate FAILED:\n" + failures.join("\n"));
  Deno.exit(1);
}
if (!json) console.log("\ncover eval gate: PASS");
