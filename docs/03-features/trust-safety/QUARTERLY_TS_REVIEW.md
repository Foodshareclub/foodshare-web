# Quarterly trust & safety review ritual

Living document — the operating record for the quarterly T&S review. Not a dated
snapshot: metric definitions, owners, and the decision log evolve here; each
quarter's outcomes land in the decision log below.

Plan of record: the architect's decision-complete plan on kanban card t_70c61a86
(decision comment, 2026-12-23). Grounded at backend `compute_community_health`
v1 (`20261216040000_community_health_weekly_metrics.sql`) plus the appeal SLA
layer (`20261222000000_appeal_sla_tracking.sql`); the v2 T&S block lands via
card t_c1bdfd7c inside the reserved schema_version-2 envelope (t_1ded5e3e
D1/D2).

Separation of cadences: the monthly appeal SLA ritual lives in the backend repo
(`foodshare-backend/docs/APPEAL_SLA_MONTHLY_REVIEW_2026-12-20.md`) and does NOT
merge with this ritual; T&S escalations route through this quarterly doc.

---

## 1. What is measured

Window convention: ISO week (Monday-start) for weekly metrics, calendar month
for the SLA layer, quarter for transparency. Filing-window convention: records
FILED in [start, end); a resolution/decision landing after the window still
counts (DSA convention). NULL ≠ zero everywhere; per-surface rates use their own
denominator. Coverage fields are restated by every consumer, never smoothed.

| # | Metric | Formula (numerator / denominator) | JSONB pointer (snapshot `metrics`) | Window | Source table(s) |
|---|--------|-----------------------------------|-------------------------------------|--------|-----------------|
| M1 | `reports_received` (per surface) | notices filed in window, per surface | `volume.listing_reports_received`, `volume.forum_reports_received` | ISO week | `post_reports.created_at`, `forum_reports.created_at` |
| M2 | `reports_per_1k_posts` (per surface) | surface reports × 1000 / surface posts created in window; NULL when denominator 0 | `rates_per_1k_posts.listing_reports_per_1k_posts`, `rates_per_1k_posts.forum_reports_per_1k_forum_posts` | ISO week | `posts.created_at`, `forum.forum_post_created_at` |
| M3 | `moderation_resolution_latency` (per surface) | median/p90 of (`resolved_at` − `created_at`) over notices filed in window with a resolution stamp; plus resolved/unresolved counts | `moderation_latency_hours.listing_notice_median_hours` (+`_p90_hours`, `_notices_resolved`, `_notices_unresolved`), same keys for `forum_` | ISO week | `post_reports` / `forum_reports` `resolved_at` |
| M4 | `appeal_reversal_rate` | upheld / (upheld + rejected) over appeals filed in window; `closed` excluded (not a decision); NULL when denominator 0 | `appeals.reversal_rate` (counts: `appeals.upheld`, `appeals.rejected`, `appeals.closed`) | ISO week | `appeals.status` |
| M5 | `appeal_decision_latency` + SLA budget | weekly: median/p90 of (`decided_at` − `created_at`) over decided appeals; monthly: `budget_share` = share of decided appeals ≤168h vs target 0.90; `breach_count` = pending past 168h at period end (strict >) | weekly: `moderation_latency_hours.appeal_decision_median_hours` / `_p90_hours`; monthly row: `metrics.budget.budget_share`, `metrics.budget.budget_target`, `metrics.pending_aging.breach_count`, `metrics.target_hours` | week + calendar month | `appeals`; `metrics.appeal_sla_monthly` |
| M6 | `enforcement_action_rate` (per surface) | listing: reports with `moderator_action ∈ {warning_sent, post_hidden, post_removed, user_banned}` / all reports filed; forum: `status ∈ {resolved_removed, resolved_warning}` / all filed; NULL when denominator 0. `dismissed` / `resolved_no_action` are outcomes, not enforcement | v2 block (t_c1bdfd7c) | ISO week | `post_reports.moderator_action`, `forum_reports.status` |
| M7 | `time_to_first_response` (per surface) | listing: median/p90 of (MIN(`moderation_actions.created_at` WHERE `related_report_id` = report) − report `created_at`) over reports with ≥1 recorded action — labeled lower bound (dismissals record no action row). forum: (MIN(`forum_moderator_logs.created_at` WHERE `target_type='report'` AND `target_id`=report) − filing) — NULL: no production writer exists; field present, coverage-noted | v2 block (t_c1bdfd7c) | ISO week | `moderation_actions.related_report_id`; `forum_moderator_logs` |
| M8 | `repeat_offender_rate` (forum scope) | distinct `target_profile_id` with a user-level action (`user_ban`/`user_mute`/`user_warn`) in window AND ≥1 such action before window start / distinct targets with ≥1 in window; NULL when denominator 0. Listing scope schema-blocked (§6) | v2 block (t_c1bdfd7c) | ISO week | `forum_moderator_logs.target_profile_id` + `action_type` |

M1–M5 are v1 fields of `metrics.compute_community_health()` (table
`metrics.community_health_weekly`); M6–M8 land in the schema_version-2 block.
The quarterly transparency set comes from `metrics.compute_transparency_report()`
(`20261215120000`), snapshot table `metrics.transparency_snapshots`.

### Thresholds

| Metric | Threshold | Encoding |
|--------|-----------|----------|
| M5 appeal SLA | budget 0.90 of decided appeals within target | named constant `metrics.appeal_sla_budget_target()` (migration `20261222000000`) |
| M5 appeal SLA | target 168h (7 days) | named constant `metrics.appeal_sla_target_hours()` (migration `20261222000000`) |
| M5 appeal SLA | critical = 2× target = 336h | alert lane `appeal_sla_breach` (api-v1-alerts check) |
| M1–M4, M6–M8 | trend review only — no numeric threshold yet | at the first review the metric owner (architect) proposes provisional thresholds anchored to observed corpus data and encodes them as named constants (CREATE OR REPLACE on a constant function — no arithmetic site carries a bare literal; t_4733b426 D1 precedent) |

Amendments to any threshold go through the metric owner via a decision card and
a named-constant migration — never a silent edit.

## 2. The ritual

| Role | Handle | Duties |
|------|--------|--------|
| Metric owner | **architect** | owns metric definitions, formulas, thresholds; sole role that may amend the metric set (via decision card → named-constant migration); presents per-metric review |
| Ritual facilitator | **lead** | runs the session per the agenda; files the evidence card (the quarterly cron assigns the card to lead); routes breaches |
| Decision recorder | **verifier** | writes decision-log entries; independent of deciders; renders per-metric verdicts. Precedent: verifier holds the monthly SLA metrics seat (`foodshare-backend/docs/APPEAL_SLA_MONTHLY_REVIEW_2026-12-20.md`, "Reviewer: verifier (metrics seat)") |
| Operator | **operator** (named escalation target) | final go/no-go on breach decisions; manual fallback filer when the cron engine is down |

All four handles are real board profiles (`architect`, `lead`, `verifier` exist
as Hermes profiles; operator is the human seat). No role is unowned; no invented
human names. If a role's handle later changes, that is an amendment by the metric
owner recorded here.

Cadence: quarterly, first week after the quarter closes (see §7). Evidence rule:
one comment on the foodshare board card filed by the facilitator; the board is
the record. Missing data is never hand-waved — a missing row means a card on the
backend lane.

## 3. Agenda (60 min)

1. **Data freshness** — one row each in `metrics.community_health_weekly` (the
   trend weeks of the quarter), `metrics.transparency_snapshots` (the quarter),
   `metrics.appeal_sla_monthly` (each month of the quarter). Missing row → card
   on the backend lane; never hand-wave.
2. **Per-metric review vs thresholds** — metric owner (architect) presents each
   of M1–M8; decision recorder (verifier) renders verdicts; NULL/coverage notes
   restated, never smoothed.
3. **Breach review** — prior-quarter decision log + `appeal_sla_breach` alert
   history; divergence between the frozen snapshot and the live alert lane
   checked per the monthly ritual's step 3 (snapshot freezes at period end; the
   live check measures at run time) before opening a card.
4. **Metric-set amendments** — metric owner only; anything else is out of order.
5. **Decisions + action items** — operator makes the go/no-go calls; recorder
   logs every decision.
6. **Next-quarter setup** — record the next review date (§7).

## 4. Decision log

One row per decision. Decisions materialize at the first pass — the verifier's
routing ruling on t_c7bec985: "Decisions are org content; the ritual doc
materializes at the first review pass."

| Date | Quarter | Metric | Decision | Rationale | Owner | Status |
|------|---------|--------|----------|-----------|-------|--------|
| 2027-01-08 | Q4-2026 | (all) | pending first pass | — | lead | open |

## 5. Escalation path

A breach — either a live `appeal_sla_breach` alert (api-v1-alerts check lane)
or a finding from the ritual itself — routes as follows:

1. Facilitator (**lead**) files a card on the responsible lane and notifies the
   operator on the board (`blocked`/`needs_input` when a decision is required).
2. Operator decides (go/no-go on the breach action).
3. Recorder (**verifier**) logs the decision in §4.

A CRITICAL cybersecurity finding on any T&S surface pauses affected work and
dependent cards (team protocol).

## 6. Open remainders

Recorded, not closed by this doc:

- `forum_moderator_logs` has no production writer (only contract-test fixtures
  insert into it) — M7-forum and M8 render NULL until one exists.
- Listing repeat-offender rate is schema-blocked: `moderation_actions` has no
  target-user column (`20261215110000:38-55`) — the ban target is not recorded
  on the action row. M8 is forum-scope only; the gap is recorded, not silently
  dropped.
- First-response stamp upgrade path: `post_reports`/`forum_reports` carry no
  `first_responded_at`-class column; M7-listing is a lower bound (dismissals
  record no action row). Upgrade = first-response stamp on the resolve write
  paths (future card, named not scheduled).
- Region dimension absent: no region column on any enforcement record; the
  dashboard slice's filter set excludes region, stated rather than omitted
  silently.

## 7. Scheduling

The cadence mechanism already exists — this doc rides it; no new cron is
created here.

- **Cron job**: `7c556c708a8e` — name `foodshare-quarterly-ts-review`, in the
  verifier profile cron store
  (`/Users/organic/.hermes/profiles/verifier/cron/jobs.json`), schedule
  `0 9 8 1,4,7,10 *` UTC (09:00 on the 8th of Jan/Apr/Jul/Oct), enabled,
  `next_run_at` 2027-01-08T09:00:00+00:00 (read back 2026-12-23).
- Each fire files the board card `ts: quarterly T&S review — <Q> <YEAR>`
  (assignee lead, initial status blocked) with the ritual checklist; the card's
  idempotency check keys on that title pattern.
- **Manual fallback** if the cron engine is down: the operator files the card by
  that title pattern.
- **Next review: 2027-01-08 09:00 UTC** (window Q4-2026: 2026-10-01 →
  2026-12-31).
- Ordering guarantee: the quarterly snapshot pg_cron (jobid 149) fires
  2027-01-05 04:15 UTC — three days before the review card — so the closing
  quarter's snapshot is usually present by the 8th.