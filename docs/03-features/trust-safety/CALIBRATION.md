# Calibration Protocol

Moderation judgment drifts unless it is measured. This document defines how
FoodShare measures whether moderators apply the
[Community Guidelines](./COMMUNITY_GUIDELINES.md) the same way — against
peers and against a sealed gold standard — and what happens at each
threshold. The item set lives at
[`calibration/calibration_set.json`](./calibration/calibration_set.json);
the scorer is [`scripts/score-moderator-calibration.ts`](../../../scripts/score-moderator-calibration.ts).

Grounding: the [Moderator Training module](./MODERATOR_TRAINING.md) §14
(calibration ritual) and the Playbook's principle that enforcement is logged,
proportional, and the same for everyone (COMMUNITY_GUIDELINES §6).

---

## 1. How a round runs

1. **Blind labeling.** Each rater labels every item in the frozen set with
   exactly one resolution action from the vocabulary
   (`dismissed`, `warning_sent`, `post_hidden`, `post_removed`,
   `user_banned` — `src/app/actions/reports.ts`), judged against the
   Community Guidelines only. No peeking at gold actions, other raters'
   labels, or past round results while labeling.
2. **Gold sealed.** The `gold_action` / `gold_rationale` fields of the set are
   the reference, not the answer key: raters never see them during a round.
   The scorer joins them afterward.
3. **Independence.** Raters label without communicating about items. A round
   baseline uses at least three independent raters.
4. **Scoring.** Labels are collected as JSON —
   `{"rater_name": {"item_id": "action"}}` — and scored:
   `bun scripts/score-moderator-calibration.ts <labels.json>`.
   The self-test (`--self-test`) proves the κ math on hand-computed fixtures
   before any round is trusted.

## 2. Metric definitions

- **Cohen's κ (pairwise).** For two raters over the same items:
  κ = (pₒ − pₑ) / (1 − pₑ), where pₒ is observed agreement and pₑ is chance
  agreement computed from each rater's marginal category distribution.
  Reported for **every rater pair**.
- **κ vs gold.** The same statistic with each rater's labels against the
  set's `gold_action`. This is the calibration measure: it answers "does this
  moderator's judgment match the documented reading of the rules?"
- Interpretation bands (Landis & Koch, as adopted by this protocol):
  ≥0.60 substantial, 0.40–0.59 moderate, <0.40 light or worse.

## 3. Thresholds

Judged on **every rater-vs-gold κ** in the round (and pairwise κ as a
drift alarm — a pair far below gold agreement means the two raters, not the
set, have diverged):

| Band            | κ           | Meaning and required action                                                                                                                            |
| --------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **PASS**        | ≥ 0.60      | Substantial agreement. Record the round (date, set version, κ per rater) in the round log; no further action.                                          |
| **CONDITIONAL** | 0.40 – 0.59 | Moderate. Record the round, run **targeted retraining** on the disagreeing items (the scorer prints them per item), and **retest within the quarter**. |
| **RECALIBRATE** | < 0.40      | The set or the training has broken. Revise the items and rationales implicated by the disagreements (§5), then **rerun the round**.                    |

A round is not "passed" by an average that hides one rater below 0.40 —
every rater is judged individually.

## 4. Cadence

A calibration round runs:

- **Quarterly** — the standing cadence, aligned with the transparency
  reporting rhythm (Playbook §4 P2).
- **Within 7 days of any COMMUNITY_GUIDELINES change** — the rules moved;
  the measurement must follow.
- **At moderator onboarding** — a new moderator's first round is their
  probation baseline.
- **After any sub-0.60 round** — the conditional/recalibration path (§3)
  ends with a passing retest, not with the calendar.

## 5. Recalibration procedure

When a round lands below the pass bar, or the set has drifted from practice:

1. **Revise the implicated items** — the disagreements the scorer printed,
   plus any rationale that no longer matches the Guidelines text.
2. **Retire broken cases** — an item where gold itself is wrong, ambiguous,
   or contradicted by a later Guidelines change is retired, not argued over.
3. **Refresh ~20% of items** per recalibration — replace retired and stale
   items with new synthetic ones in the same schema; keep the set ≥30 items
   with every reason class represented and the edge coverage intact
   (expired-vs-misleading, duplicate-vs-legitimate-repost, conduct-via-listing,
   minors-safety escalation, retaliation counter-report, AI-hide
   confirm/reverse).
4. **Version-stable within a quarter** — the set carries a `version` field;
   once a quarter's rounds are scored against a version, that version is
   frozen for the quarter. Mid-quarter edits land in the next version.
5. Synthetic content only — no real member data, no PII, no
   credential-shaped strings, ever.

## 6. Baseline measurement

The first measured baseline (three independent rater rounds against this
frozen set, κ recorded per rater) is owned by the agreement-score leg of the
moderator-training umbrella — card **t_73d0f1c9** (lead: 3 independent
rating rounds + measured kappa baseline recorded).

**Measured 2026-12-18** — set v1.0.0 (35 items, frozen), three independent
agent rating passes: isolated contexts, the Community Guidelines as the only
authority, no gold labels and no cross-rater visibility during rating. All
three passes ran the same base model, so the inter-rater figures below
measure isolated-pass consistency, not a human-panel spread. Raw rater
records (labels + per-item rationales) and the scored round file live under
[`calibration/baselines/2026-12-18/`](./calibration/baselines/2026-12-18/);
`round.json` is the scorer-format labels projection of the three raw files.

Scorer command, from the repo root (the round was scored twice; exit 0 both
runs, byte-identical output; `--self-test` 4/4 PASS, exit 0, before the
round):

    bun scripts/score-moderator-calibration.ts docs/03-features/trust-safety/calibration/baselines/2026-12-18/round.json

| Comparison      |  N |  pₒ  |  pₑ  |   κ   | Verdict      |
| --------------- | -- | ---- | ---- | ----- | ------------ |
| rater-1 ↔ rater-2 | 35 | 0.857 | 0.304 | 0.795 | PASS |
| rater-1 ↔ rater-3 | 35 | 0.943 | 0.318 | 0.916 | PASS |
| rater-2 ↔ rater-3 | 35 | 0.914 | 0.307 | 0.876 | PASS |
| rater-1 vs gold | 35 | 0.686 | 0.252 | 0.580 | CONDITIONAL |
| rater-2 vs gold | 35 | 0.600 | 0.256 | 0.463 | CONDITIONAL |
| rater-3 vs gold | 35 | 0.686 | 0.257 | 0.577 | CONDITIONAL |

Mean pairwise κ (mean of the three printed pairwise values): **0.862**.

**Round classification: CONDITIONAL.** §3 judges every rater-vs-gold κ
individually: all three land in 0.40–0.59, none reaches the 0.60 PASS bar,
and none falls below 0.40. The conditional path applies — targeted
retraining on the disagreeing items (the scorer prints them per item) and
retest within the quarter.

Baseline finding: inter-rater agreement is high while gold agreement is only
moderate, and the divergence is systematic. All three raters missed all six
gold `post_hidden` items (cal-11, cal-14, cal-21, cal-22, cal-25, cal-32),
reading them as removals/bans or as warnings instead of "hold pending human
review"; every rater also diverged on gold `dismissed` (cal-15) and on the
conduct items gold `post_removed` (cal-06, cal-08), and all three chose
`post_removed` where gold reserves `user_banned` (cal-07). The hold-step
semantics and single-instance proportionality are where the documented
reading and agent judgment part ways; retraining should target exactly
those.
