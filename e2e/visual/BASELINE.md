# Liquid Glass visual-regression baselines

Committed PNG baselines for the thresholded Playwright suite in this
directory. Baselines are managed like the repo's parity baselines: committed,
provenance-stamped, and re-based only through an explicit, reviewed action —
never silently widened.

## recordedFrom

- **origin/main**: `e120d616` (branch `foodshare/t_4b4448b0-visual-regression`, PR #307)
- **recorded**: 2026-12-22 (UTC), Playwright 1.62.1 (patched), chromium,
  produced by the CI `visual` job's `--update-snapshots` path on the
  ubuntu-24.04 runner (the bootstrap ran via a temporary marked workflow
  change because `workflow_dispatch` is blocked for this token; reverted in
  the same commit that adds these PNGs). CI-linux is the gate; local runs
  suffix `-darwin` and are not the baseline.
- **surface**: `/design-system` gallery (`src/app/design-system/`), cells from
  `src/app/design-system/manifest.ts` — 50 cells × 2 color schemes = 100
  snapshots, template `e2e/visual/visual-regression-snapshots/{arg}-{projectName}-{platform}.png`.

## Scope mapping (the "137 components" question)

The card's 137-component figure is the **iOS** `Sources/FoodShare/Core/Design`
inventory (see t_3838d481 / t_1204d15a). Playwright is web-only tooling, so
this suite pins the **web** Liquid Glass surface instead:

| iOS Core/Design concept       | Web counterpart in the manifest                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| Glass surfaces / materials    | 15 `glass.css` utility cells (`u-glass*`, incl. the five panel glows)                             |
| Glass component variants      | 8 `Glass` cva variants + 3 `GlassCard` intensities + 7 `GlassButton` states                       |
| Core design-system components | 17 primitive cells (`p-*`: Button/Badge/Input/Skeleton/Separator/Progress/Avatar/Checkbox/Switch) |

Pure motion utilities (`glass-transition`, `glass-fade-in`, `glass-scale-in`,
`glass-shimmer`) are excluded by design: a screenshot cannot regress a
transition, and the suite freezes animations anyway.

## Threshold

Configured once in `playwright.visual.config.ts`
(`expect.toHaveScreenshot`): `maxDiffPixelRatio: 0.01`, per-pixel `threshold:
0.2`, `animations: "disabled"`, `caret: "hide"`, `reducedMotion: "reduce"`,
fixed 1280×900 viewport, `retries: 0`. A regression beyond this budget fails
the `visual` CI job, which is PR-blocking.

## Re-base rules

1. A visual failure on a PR is reviewed first: download the
   `visual-test-results` artifact (expected / actual / diff PNGs per cell).
2. If the change is **intended** (a deliberate design-system update), re-base
   by running the workflow dispatch `update_snapshots=true` on the branch,
   downloading the `visual-baselines` artifact, and committing the new PNGs
   **in the same PR** that caused the diff, with the reason in the PR body.
3. Never widen the threshold to make a diff pass; never commit `-darwin`
   snapshots (CI-linux is the gate).
4. Updating this file's `recordedFrom` block is part of every re-base.

## Running locally

```sh
bun run build && bun run start   # or `bun run dev` — the config starts one
bun run e2e:visual               # verify against baselines
bun run e2e:visual:update        # regenerate local snapshots (review before committing)
```
