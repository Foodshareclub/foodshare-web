-- t_04a05c5d: Appeal SLA tracking — encoded TTD target + budget + breach
-- alert + monthly review (spec from t_2b96438c premise record, comment 4832).
--
-- Problem: the 7-day appeal-decision target existed only as policy prose
-- (REPORTING_AND_APPEALS.md:38). Measurement existed (appeal_decision_median
-- _hours/p90 in the weekly community-health snapshot, appeal_median_hours in
-- the quarterly transparency report) but there was no encoded SLI target, no
-- error budget, no breach alert, and no monthly review artifact. This
-- migration encodes the target as named constants, records a monthly SLA
-- snapshot, widens the alert vocabulary for the breach page, and schedules
-- the monthly recorder.
--
-- SLI definition (settled on the card; do not re-decide):
--   * appeal decision time = decided_at - created_at over DECIDED appeals
--     (status IN upheld/rejected; 'closed' excluded — house convention,
--     20261216040000: a closed appeal is not a decision). Window: appeals
--     FILED in [p_start, p_end); a decision landing after the window still
--     counts (DSA convention, 20261215120000).
--   * pending aging = now() - created_at over pending/under_review. For the
--     frozen snapshot the aging reference is p_end (month end); the live
--     breach alert (api-v1-alerts checkAppealSlaBreach) measures at run time.
--   * budget = share of decided appeals meeting the target (inclusive <=)
--     against a 0.90 budget target; breach count = appeals pending/
--     under_review whose age at p_end exceeds the target (strict >).
--
-- Named constants (t_4733b426 D1 precedent: provisional thresholds render as
-- named constants, amendable without code archaeology):
--   * metrics.appeal_sla_target_hours() = 168 (7 days,
--     REPORTING_AND_APPEALS.md:38)
--   * metrics.appeal_sla_budget_target() = 0.90 (provisional)
-- Amend by CREATE OR REPLACE on the constant function; every consumer reads
-- the function, so no arithmetic site carries a bare literal.
--
-- Cadence: MONTHLY (calendar month, date_trunc('month')). Parallel to
-- community_health_weekly (weekly) and transparency_snapshots (quarterly) —
-- one snapshot table per cadence, the house pattern. This deliberately does
-- NOT extend compute_community_health(): its schema_version-2 envelope is
-- reserved and sequenced for the food_safety/T&S blocks (t_1ded5e3e D1/D2).
--
-- Access: metrics-schema pattern (20261015000000 + 20261215120000): RLS
-- enabled with no policies, no grants to client roles, service_role only.
-- Functions are SECURITY INVOKER with search_path pinned to '' and every
-- reference schema-qualified (strictest house pattern, 20261215090000).
-- EXECUTE is revoked from PUBLIC and granted to service_role only.
-- Aggregates only — no ids, no contact details, no free text, no IPs.

-- ---------------------------------------------------------------------------
-- 1. Named constants: the SLA target and the budget target.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.appeal_sla_target_hours()
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
SELECT 168::numeric
$$;

COMMENT ON FUNCTION metrics.appeal_sla_target_hours() IS 'Appeal SLA target: 168 hours (7 days), per REPORTING_AND_APPEALS.md:38 ("Appeals are decided within a defined window (target: 7 days)"). Provisional — amend here (CREATE OR REPLACE) without touching any arithmetic site; every consumer reads this function (t_04a05c5d, t_4733b426 D1 precedent).';

CREATE OR REPLACE FUNCTION metrics.appeal_sla_budget_target()
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
SELECT 0.90::numeric
$$;

COMMENT ON FUNCTION metrics.appeal_sla_budget_target() IS 'Appeal SLA error budget: the monthly share of decided appeals that must meet the 168h target (0.90, provisional). Amend here (CREATE OR REPLACE); consumers read this function (t_04a05c5d).';

-- ---------------------------------------------------------------------------
-- 2. Monthly snapshot table (one frozen row per calendar month).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS metrics.appeal_sla_monthly (
    period_start timestamptz NOT NULL,
    period_end timestamptz NOT NULL,
    metrics jsonb NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT appeal_sla_monthly_pkey PRIMARY KEY (period_start, period_end),
    CONSTRAINT appeal_sla_monthly_window_check CHECK (period_end > period_start)
);

COMMENT ON TABLE metrics.appeal_sla_monthly IS 'Appeal SLA monthly snapshots (t_04a05c5d): one frozen JSONB per calendar month — decision-time median/p90, budget share vs the 0.90 target, and the pending-past-target breach count. Upserted by metrics.record_appeal_sla_month(); read by admins/service-role for the monthly review ritual (docs/APPEAL_SLA_MONTHLY_REVIEW_2026-12-20.md). Survives content purges — the trend record outlives the rows it counts.';
COMMENT ON COLUMN metrics.appeal_sla_monthly.metrics IS 'Output of metrics.compute_appeal_sla_monthly() for the window; schema_version field inside marks the metric-set version.';

ALTER TABLE metrics.appeal_sla_monthly ENABLE ROW LEVEL SECURITY;
-- No policies on purpose: service_role (BYPASSRLS) is the only reader/writer,
-- same shape as metrics.community_health_weekly (20261216040000) and
-- metrics.transparency_snapshots (20261215120000). anon/authenticated hold
-- no table privileges.
REVOKE ALL ON TABLE metrics.appeal_sla_monthly FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE metrics.appeal_sla_monthly TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Compute: the monthly SLA JSONB.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.compute_appeal_sla_monthly(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
WITH
-- Appeals FILED in the window (DSA convention: a decision landing after the
-- window still counts for a filing inside it — 20261215120000).
filed AS (
    SELECT status, created_at, decided_at
    FROM public.appeals
    WHERE created_at >= p_start AND created_at < p_end
),
-- Decided = upheld/rejected with a decision stamp. 'closed' excluded
-- (withdrawn/merged is not a decision — house convention 20261216040000).
decided AS (
    SELECT created_at, decided_at
    FROM filed
    WHERE status IN ('upheld', 'rejected')
      AND decided_at IS NOT NULL
),
agg AS (
    SELECT
        (SELECT count(*) FROM decided) AS decided_count,
        (SELECT count(*) FROM decided
          WHERE EXTRACT(EPOCH FROM (decided_at - created_at)) / 3600.0
                <= metrics.appeal_sla_target_hours()) AS within_target_count,
        (SELECT ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (decided_at - created_at))) / 3600.0)::numeric, 2)
         FROM decided) AS decision_median_hours,
        (SELECT ROUND((percentile_cont(0.9) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (decided_at - created_at))) / 3600.0)::numeric, 2)
         FROM decided) AS decision_p90_hours,
        -- Pending aging: the queue gauge at p_end, unbounded below (every
        -- appeal pending/under_review past the target at month end, whenever
        -- filed). Status is current-state — a later decision removes the row
        -- on a re-record; generated_at stamps the record so a re-record is
        -- visible (house honesty convention).
        (SELECT count(*) FROM public.appeals
          WHERE status IN ('pending', 'under_review')
            AND created_at <= p_end) AS pending_count,
        (SELECT count(*) FROM public.appeals
          WHERE status IN ('pending', 'under_review')
            AND created_at <= p_end
            AND EXTRACT(EPOCH FROM (p_end - created_at)) / 3600.0
                > metrics.appeal_sla_target_hours()) AS breach_count,
        (SELECT ROUND((MAX(EXTRACT(EPOCH FROM (p_end - created_at))) / 3600.0)::numeric, 2)
         FROM public.appeals
         WHERE status IN ('pending', 'under_review')
           AND created_at <= p_end) AS oldest_pending_age_hours,
        (SELECT min(created_at) FROM public.appeals) AS appeals_first
)
SELECT jsonb_build_object(
    'schema_version', 1,
    'period', jsonb_build_object('start', p_start, 'end', p_end),
    'generated_at', now(),
    'target_hours', metrics.appeal_sla_target_hours(),
    'decision_time_hours', jsonb_build_object(
        'median_hours', a.decision_median_hours,
        'p90_hours', a.decision_p90_hours,
        'decided_count', a.decided_count,
        'note', 'Decision time = decided_at - created_at over appeals FILED in the window with status upheld/rejected and a decision stamp; a decision landing after the window still counts (DSA convention, 20261215120000). closed appeals are excluded — a closed appeal is not a decision (20261216040000). NULL when no decided appeals in the window.'
    ),
    'budget', jsonb_build_object(
        'decided_count', a.decided_count,
        'within_target_count', a.within_target_count,
        'budget_share',
            CASE WHEN a.decided_count = 0 THEN NULL
                 ELSE ROUND(a.within_target_count::numeric / a.decided_count, 4) END,
        'budget_target', metrics.appeal_sla_budget_target(),
        'budget_met',
            CASE WHEN a.decided_count = 0 THEN NULL
                 ELSE ROUND(a.within_target_count::numeric / a.decided_count, 4)
                      >= metrics.appeal_sla_budget_target() END,
        'note', 'budget_share = share of decided appeals with decision time <= target (inclusive), against budget_target (0.90, provisional). NULL-not-zero when the window has no decided appeals.'
    ),
    'pending_aging', jsonb_build_object(
        'pending_count', a.pending_count,
        'breach_count', a.breach_count,
        'oldest_pending_age_hours', a.oldest_pending_age_hours,
        'note', 'Queue gauge at period end: appeals pending/under_review whose age at p_end exceeds the target (strict >). Unbounded below — the overdue queue the month ends with, whenever filed. Status is current-state; re-recording recomputes (generated_at stamps the record). The live breach alert (api-v1-alerts) measures the same gauge at run time.'
    ),
    'coverage', jsonb_build_object(
        'appeals_first_record', a.appeals_first,
        'note', 'No backfill exists before the appeals first record; a reporting window starting earlier undercounts. Trend consumers must restate the coverage field.'
    )
)
FROM agg a;
$$;

COMMENT ON FUNCTION metrics.compute_appeal_sla_monthly(timestamptz, timestamptz) IS 'Appeal SLA metrics for [p_start, p_end): decision-time median/p90 over decided (upheld/rejected) appeals filed in the window, budget share vs the 0.90 target, and the pending-past-target breach count at p_end. Named constants via appeal_sla_target_hours()/appeal_sla_budget_target(). Aggregates only — no ids, no contact details, no free text, no IPs. service_role only.';

-- ---------------------------------------------------------------------------
-- 4. Record: idempotent upsert + previous-month helper.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.record_appeal_sla_month(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
INSERT INTO metrics.appeal_sla_monthly (period_start, period_end, metrics)
VALUES (p_start, p_end, metrics.compute_appeal_sla_monthly(p_start, p_end))
ON CONFLICT (period_start, period_end)
DO UPDATE SET metrics = EXCLUDED.metrics, generated_at = now()
RETURNING metrics.appeal_sla_monthly.metrics;
$$;

COMMENT ON FUNCTION metrics.record_appeal_sla_month(timestamptz, timestamptz) IS 'Compute + upsert the snapshot for one calendar month. Idempotent: re-recording a window recomputes in place (corrections are re-computes, not edits of published history — the record stamps generated_at so a re-record is visible). service_role only.';

CREATE OR REPLACE FUNCTION metrics.record_previous_appeal_sla_month()
RETURNS jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
SELECT metrics.record_appeal_sla_month(
    date_trunc('month', now()) - interval '1 month',
    date_trunc('month', now())
);
$$;

COMMENT ON FUNCTION metrics.record_previous_appeal_sla_month() IS 'Record the previous full calendar month''s snapshot; run by the monthly pg_cron job (appeal-sla-monthly, 1st 00:30). Feeds the monthly review ritual (docs/APPEAL_SLA_MONTHLY_REVIEW_2026-12-20.md). service_role only.';

REVOKE ALL ON FUNCTION metrics.appeal_sla_target_hours() FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.appeal_sla_budget_target() FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.compute_appeal_sla_monthly(timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.record_appeal_sla_month(timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.record_previous_appeal_sla_month() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.appeal_sla_target_hours() TO service_role;
GRANT EXECUTE ON FUNCTION metrics.appeal_sla_budget_target() TO service_role;
GRANT EXECUTE ON FUNCTION metrics.compute_appeal_sla_monthly(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION metrics.record_appeal_sla_month(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION metrics.record_previous_appeal_sla_month() TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Alert vocabulary: add appeal_sla_breach (12 members).
-- ---------------------------------------------------------------------------

ALTER TABLE metrics.alerts DROP CONSTRAINT IF EXISTS metrics_alerts_alert_type_check;

ALTER TABLE metrics.alerts ADD CONSTRAINT metrics_alerts_alert_type_check
  CHECK (alert_type IN (
    'error_rate_high',
    'latency_high',
    'circuit_breaker_open',
    'login_spike',
    'vault_failures',
    'connection_pool_exhaustion',
    'service_unhealthy',
    'enrich_queue_pending_high',
    'ai_budget_high',
    'row_count_delta_anomaly',
    'retention_violation',
    'appeal_sla_breach'
  ));

DO $$
DECLARE
  v_members integer;
BEGIN
  SELECT count(*) INTO v_members
  FROM pg_constraint
  WHERE conname = 'metrics_alerts_alert_type_check'
    AND contype = 'c';
  IF v_members <> 1 THEN
    RAISE EXCEPTION 'appeal SLA migration: expected exactly one metrics_alerts_alert_type_check constraint, found %', v_members;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Monthly recorder (house idempotent-schedule idiom, 20261215080000;
-- job-existence-guarded unschedule per 20261219060000/20261219130000).
-- Pure SQL housekeeping — pg_cron-direct per rule 16; target and schedule
-- land in the same migration per rule 17.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'appeal-sla-monthly'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'appeal-sla-monthly',
            '30 0 1 * *',
            $cron$SELECT metrics.record_previous_appeal_sla_month();$cron$
        );
    END IF;
END;
$$;