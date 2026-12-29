# Flake quarantine policy

Scope: unit test lanes in CI — `test:ci` (Bun) and, for the pre-existing
retry precedent, the Playwright e2e lane. The backend carries the parallel
document for its Bun + Deno lanes (`foodshare-backend/docs/FLAKE_QUARANTINE_POLICY.md`);
the two are deliberately parallel, and the load-gate's own quarantine procedure
(`foodshare-backend/docs/LOAD_CI_POLICY.md` §4) is the precedent both follow.

Registry: `docs/FLAKE_QUARANTINE.json` (machine-readable). Enforcement:
`scripts/check-flake-quarantine.ts`, wired into the test lane and into the
weekly review job `.github/workflows/flake-quarantine-review.yml`.

## 1. Flake definition

**Flaky (definition):** within 3 consecutive CI runs of the same lane with no
deploy or SUT change in between (same commit — no code, dependency, or workflow
change), the test shows ≥1 red and ≥1 green; OR a red whose verdict log shows
infra symptoms (runner provisioning failure, dependency/registry outage,
OOM/kill unrelated to the test's assertions).

## 2. Quarantine action (any team member, no approval needed)

One step: add a registry row to `docs/FLAKE_QUARANTINE.json`, plus the
test-level skip marker at the test's location. The skip is the enforcement; the
registry row is the tracking + expiry mechanism.

```json
{
  "test": "<exact test name as the runner reports it, or a repo-relative file path>",
  "quarantined": "YYYY-MM-DD",
  "reason": "<flake evidence: run links, symptom>",
  "card": "t_xxxxxxxx",
  "expiry": "<quarantine date + at most 14 days, YYYY-MM-DD>"
}
```

The `test` id takes two forms, both enforced by `--enforce` (§8):

- **Test name (primary):** the exact name the runner reports in its junit
  report; `--enforce` runs it through bun's `--test-name-pattern`. Only that
  test needs the skip marker.
- **File path (secondary):** a repo-relative path to a test file. This is
  FILE-level quarantine — every test in the file must carry the skip marker
  (bun positional filters select files, not tests).

Skip marker: Bun `test.skip` / `describe.skip` (the `test:ci` corpus is Bun).
Post the flake evidence (run links) on the tracking card named in the row.

## 3. Removal (one step)

Remove the registry row, THEN remove the skip marker — in that order. CI fails
on a quarantined id that ran without a skip marker, so the row must be gone
before the skip is. A row whose test no longer exists is stale: the checker
fails it under `--enforce` and the row gets removed.

## 4. Exit criteria (de-quarantine)

Root cause fixed AND 5 consecutive greens (the LOAD_CI_POLICY §4 discipline),
then remove per §3.

## 5. Max quarantine: 14 days

A test red-for-two-weeks is noise, not signal — at day 14 escalate to lead:
fix, re-base, or formally retire. The checker fails an entry whose expiry has
passed (today > expiry) and rejects an expiry more than 14 days past the
quarantine date, so the cap cannot be extended by editing the row.

## 6. Never weaken an assertion to quarantine

Skipping is sanctioned; editing an assertion or expectation to make a test pass
is not. The same clause LOAD_CI_POLICY §4 writes for thresholds, written for
tests.

## 7. Retry cap

Every CI test lane carries an explicit cap of 1 retry — the Playwright e2e
precedent (`retries: process.env.CI ? 1 : 0`) extended to the unit lane:

| Lane | Cap |
|------|-----|
| web `test:ci` (Bun) | `--retry=1` |
| web Playwright e2e | `retries: CI ? 1 : 0` (pre-existing) |

Semantics (verified on the pinned runtime): a flaky-once test passes on its
retry; a flaky-twice test still fails. No lane retries more than the cap, and
no per-test `retry` option may exceed it.

## 8. CI enforcement

- `scripts/check-flake-quarantine.ts` fails the job on: malformed registry,
  expiry beyond 14 days, expired entries, and (with `--junit`/`--enforce`) a
  quarantined test that failed or ran without its skip marker.
- The `test:ci` matrix leg runs `--enforce` (registry check + a junit run of
  the quarantined ids: file-path ids positionally, test-name ids through
  `--test-name-pattern`).
- Weekly review: `flake-quarantine-review.yml` (Mondays) prints the registry
  with age and fails when any entry is expired; the report uploads as an
  artifact (retention-days: 7, the storage-hygiene cap).