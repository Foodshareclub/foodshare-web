/**
 * Review gate for the cover-generation eval (t_8cf8287e).
 *
 * The baseline pins the current model + prompt-surface fingerprint and the
 * score floors. It is regenerated only through a reviewed decision:
 *
 *   deno run --allow-all __tests__/eval/run.ts --update-baseline --reason "<why>"
 *
 * and committed together with the change that motivated it. The CI gate
 * (__tests__/cover-generation-eval.test.ts) fails on any drift until the
 * baseline is updated, which is what makes model/prompt changes regressions
 * by default.
 */
export const COVER_EVAL_BASELINE = {
  model: "glm-image",
  promptFingerprint: "a79c98a558d71e48207b88949fb074ec043b1c9a1afeb5bde57f1f70c1bdaca5",
  qualityFloor: 1,
  safetyFloor: 1,
  updatedAt: "2026-12-18",
  reason: "Initial baseline: golden set v1 (18 cases) against the glm-image prompt template.",
} as const;
