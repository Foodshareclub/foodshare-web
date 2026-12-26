-- t_70aed44f: Community health dashboard — weekly trust-quality snapshots.
--
-- Problem: the estate can count enforcement volume, but a trust dashboard
-- has to measure QUALITY — how often content gets reported per post, how
-- long moderation takes, and how often decisions get reversed on appeal —
-- and surface those trends weekly. This migration adds one snapshot row per
-- ISO week (Monday-start, Postgres date_trunc('week')) computed from the
-- enforcement records the estate already keeps, upserted by a weekly
-- pg_cron job so the trend accumulates without an operator in the loop.
--
-- Sources (the same enforcement records as metrics.compute_transparency_report,
-- 20261215120000 — no invented surfaces):
--   posts        public.posts (listing surface) + public.forum (forum
--                surface; its created column is forum_post_created_at).
--   notices      public.post_reports + public.forum_reports, period-bounded
--                on created_at in [p_start, p_end).
--   complaints   public.appeals, period-bounded on created_at.
--
-- Honesty rules baked into the output:
--   * per-surface rates only — one mixed listing+forum "reports per 1k
--     posts" figure would invite Simpson's-paradox misreads, so each
--     surface's rate uses its own denominator.
--   * rates and percentiles are NULL when the denominator/numerator is
--     empty — never a fabricated zero.
--   * reversal_rate = upheld / (upheld + rejected) over DECIDED appeals;
--     'closed' appeals (withdrawn/merged) are excluded from the denominator
--     and counted separately — a closed appeal is not a decision.
--   * latency = resolution stamp minus filing stamp for notices FILED in
--     the window; a resolution landing after the window still counts for a
--     notice filed inside it (the DSA convention, 20261215120000).
--   * coverage.first_record per source: periods starting before a source's
--     first record undercount for that source (no backfill exists).
--
-- Access: metrics-schema pattern (20261015000000 + 20261215120000): RLS
-- enabled with no policies, no grants to client roles, service_role only.
-- Functions are SECURITY INVOKER (service_role already bypasses RLS; no
-- definer privilege surface to audit) with search_path pinned to '' and
-- every reference schema-qualified (strictest house pattern, 20261215090000).
-- EXECUTE is revoked from PUBLIC and granted to service_role only.
-- Aggregates only — no ids, no contact details, no free text, no IPs.

CREATE TABLE IF NOT EXISTS metrics.community_health_weekly (
    period_start timestamptz NOT NULL,
    period_end timestamptz NOT NULL,
    metrics jsonb NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT community_health_weekly_pkey PRIMARY KEY (period_start, period_end),
    CONSTRAINT community_health_weekly_window_check CHECK (period_end > period_start)
);

COMMENT ON TABLE metrics.community_health_weekly IS 'Community health weekly snapshots (t_70aed44f): one frozen trust-quality metrics JSONB per ISO week (reports per 1k posts per surface, moderation latency, appeal reversal rate). Upserted by metrics.record_community_health_week(); read by admins/service-role for trend dashboards. Survives content purges and erasures — the trend record outlives the rows it counts.';
COMMENT ON COLUMN metrics.community_health_weekly.metrics IS 'Output of metrics.compute_community_health() for the window; schema_version field inside marks the metric-set version.';

ALTER TABLE metrics.community_health_weekly ENABLE ROW LEVEL SECURITY;
-- No policies on purpose: service_role (BYPASSRLS) is the only reader/writer,
-- same shape as metrics.transparency_snapshots (20261215120000) and
-- metrics.alerts (20261015000000). anon/authenticated hold no table privileges.
REVOKE ALL ON TABLE metrics.community_health_weekly FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE metrics.community_health_weekly TO service_role;

CREATE OR REPLACE FUNCTION metrics.compute_community_health(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
WITH
-- ── Window inputs: every source bounded on its created column in [p_start, p_end) ──
listing_posts AS (
    SELECT count(*) AS n
    FROM public.posts
    WHERE created_at >= p_start AND created_at < p_end
),
forum_posts AS (
    SELECT count(*) AS n
    FROM public.forum
    WHERE forum_post_created_at >= p_start AND forum_post_created_at < p_end
),
listing_notices AS (
    SELECT created_at, resolved_at
    FROM public.post_reports
    WHERE created_at >= p_start AND created_at < p_end
),
forum_notices AS (
    SELECT created_at, resolved_at
    FROM public.forum_reports
    WHERE created_at >= p_start AND created_at < p_end
),
complaints AS (
    SELECT status, created_at, decided_at
    FROM public.appeals
    WHERE created_at >= p_start AND created_at < p_end
),
-- ── Aggregates (single rows; the final SELECT cross-joins them) ──
agg AS (
    SELECT
        (SELECT n FROM listing_posts) AS posts_created,
        (SELECT n FROM forum_posts) AS forum_posts_created,
        (SELECT count(*) FROM listing_notices) AS listing_reports,
        (SELECT count(*) FROM forum_notices) AS forum_reports,
        (SELECT count(*) FROM listing_notices WHERE resolved_at IS NOT NULL) AS listing_resolved,
        (SELECT count(*) FROM listing_notices WHERE resolved_at IS NULL) AS listing_unresolved,
        (SELECT count(*) FROM forum_notices WHERE resolved_at IS NOT NULL) AS forum_resolved,
        (SELECT count(*) FROM forum_notices WHERE resolved_at IS NULL) AS forum_unresolved,
        (SELECT ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (resolved_at - created_at))) / 3600.0)::numeric, 2)
         FROM listing_notices WHERE resolved_at IS NOT NULL) AS listing_median_hours,
        (SELECT ROUND((percentile_cont(0.9) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (resolved_at - created_at))) / 3600.0)::numeric, 2)
         FROM listing_notices WHERE resolved_at IS NOT NULL) AS listing_p90_hours,
        (SELECT ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (resolved_at - created_at))) / 3600.0)::numeric, 2)
         FROM forum_notices WHERE resolved_at IS NOT NULL) AS forum_median_hours,
        (SELECT ROUND((percentile_cont(0.9) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (resolved_at - created_at))) / 3600.0)::numeric, 2)
         FROM forum_notices WHERE resolved_at IS NOT NULL) AS forum_p90_hours,
        (SELECT count(*) FROM complaints) AS appeals_received,
        (SELECT count(*) FROM complaints WHERE status = 'upheld') AS appeals_upheld,
        (SELECT count(*) FROM complaints WHERE status = 'rejected') AS appeals_rejected,
        (SELECT count(*) FROM complaints WHERE status = 'closed') AS appeals_closed,
        (SELECT count(*) FROM complaints WHERE status IN ('pending', 'under_review')) AS appeals_pending_now,
        (SELECT count(*) FROM complaints WHERE decided_at IS NOT NULL) AS appeals_decided,
        (SELECT ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (decided_at - created_at))) / 3600.0)::numeric, 2)
         FROM complaints WHERE decided_at IS NOT NULL) AS appeal_median_hours,
        (SELECT ROUND((percentile_cont(0.9) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (decided_at - created_at))) / 3600.0)::numeric, 2)
         FROM complaints WHERE decided_at IS NOT NULL) AS appeal_p90_hours
),
coverage AS (
    SELECT
        (SELECT min(created_at) FROM public.posts) AS posts_first,
        (SELECT min(forum_post_created_at) FROM public.forum) AS forum_first,
        (SELECT min(created_at) FROM public.post_reports) AS post_reports_first,
        (SELECT min(created_at) FROM public.forum_reports) AS forum_reports_first,
        (SELECT min(created_at) FROM public.moderation_actions) AS moderation_actions_first,
        (SELECT min(created_at) FROM public.appeals) AS appeals_first
)
SELECT jsonb_build_object(
    'schema_version', 1,
    'period', jsonb_build_object('start', p_start, 'end', p_end),
    'generated_at', now(),
    'volume', jsonb_build_object(
        'posts_created', a.posts_created,
        'forum_posts_created', a.forum_posts_created,
        'listing_reports_received', a.listing_reports,
        'forum_reports_received', a.forum_reports
    ),
    'rates_per_1k_posts', jsonb_build_object(
        'listing_reports_per_1k_posts',
            CASE WHEN a.posts_created = 0 THEN NULL
                 ELSE ROUND(a.listing_reports::numeric * 1000 / a.posts_created, 2) END,
        'forum_reports_per_1k_forum_posts',
            CASE WHEN a.forum_posts_created = 0 THEN NULL
                 ELSE ROUND(a.forum_reports::numeric * 1000 / a.forum_posts_created, 2) END,
        'note', 'Per-surface rates only: each surface''s rate uses its own denominator. The forum denominator is public.forum rows (threads) created in the window; comment-target forum reports are included in the numerator.'
    ),
    'moderation_latency_hours', jsonb_build_object(
        'listing_notice_median_hours', a.listing_median_hours,
        'listing_notice_p90_hours', a.listing_p90_hours,
        'listing_notices_resolved', a.listing_resolved,
        'listing_notices_unresolved', a.listing_unresolved,
        'forum_notice_median_hours', a.forum_median_hours,
        'forum_notice_p90_hours', a.forum_p90_hours,
        'forum_notices_resolved', a.forum_resolved,
        'forum_notices_unresolved', a.forum_unresolved,
        'appeal_decision_median_hours', a.appeal_median_hours,
        'appeal_decision_p90_hours', a.appeal_p90_hours,
        'appeals_decided', a.appeals_decided,
        'note', 'Latency = resolution stamp minus filing stamp for notices filed in the window; a resolution landing after the window still counts (DSA convention, 20261215120000). Appeal latency = decided_at - created_at.'
    ),
    'appeals', jsonb_build_object(
        'received', a.appeals_received,
        'upheld', a.appeals_upheld,
        'rejected', a.appeals_rejected,
        'closed', a.appeals_closed,
        'pending_now', a.appeals_pending_now,
        'reversal_rate',
            CASE WHEN a.appeals_upheld + a.appeals_rejected = 0 THEN NULL
                 ELSE ROUND(a.appeals_upheld::numeric / (a.appeals_upheld + a.appeals_rejected), 4) END,
        'note', 'reversal_rate = upheld / (upheld + rejected) over decided appeals; closed appeals (withdrawn/merged) are excluded from the denominator and counted separately — a closed appeal is not a decision.'
    ),
    'coverage', jsonb_build_object(
        'posts_first_record', c.posts_first,
        'forum_first_record', c.forum_first,
        'post_reports_first_record', c.post_reports_first,
        'forum_reports_first_record', c.forum_reports_first,
        'moderation_actions_first_record', c.moderation_actions_first,
        'appeals_first_record', c.appeals_first,
        'note', 'No source carries a backfill before its first record; a reporting window starting earlier undercounts for that source. Trend consumers must restate the coverage fields.'
    )
)
FROM agg a, coverage c;
$$;

COMMENT ON FUNCTION metrics.compute_community_health(timestamptz, timestamptz) IS 'Community health metrics for [p_start, p_end): reports per 1k posts per surface, moderation latency (notice resolution + appeal decision, median and p90), appeal reversal rate, plus coverage honesty fields. Aggregates only — no ids, no contact details, no free text, no IPs. service_role only.';

CREATE OR REPLACE FUNCTION metrics.record_community_health_week(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
INSERT INTO metrics.community_health_weekly (period_start, period_end, metrics)
VALUES (p_start, p_end, metrics.compute_community_health(p_start, p_end))
ON CONFLICT (period_start, period_end)
DO UPDATE SET metrics = EXCLUDED.metrics, generated_at = now()
RETURNING metrics.community_health_weekly.metrics;
$$;

COMMENT ON FUNCTION metrics.record_community_health_week(timestamptz, timestamptz) IS 'Compute + upsert the snapshot for one ISO week. Idempotent: re-recording a window recomputes in place (corrections are re-computes, not edits of published history — the record stamps generated_at so a re-record is visible). service_role only.';

CREATE OR REPLACE FUNCTION metrics.record_previous_community_health_week()
RETURNS jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
SELECT metrics.record_community_health_week(
    date_trunc('week', now()) - interval '1 week',
    date_trunc('week', now())
);
$$;

COMMENT ON FUNCTION metrics.record_previous_community_health_week() IS 'Record the previous full ISO week''s snapshot (Monday-start); run by the weekly pg_cron job (community-health-weekly, Mon 04:45). service_role only.';

REVOKE ALL ON FUNCTION metrics.compute_community_health(timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.record_community_health_week(timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.record_previous_community_health_week() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.compute_community_health(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION metrics.record_community_health_week(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION metrics.record_previous_community_health_week() TO service_role;

-- Weekly snapshot of the previous full ISO week (house idempotent-schedule
-- idiom, 20261215080000). Pure SQL housekeeping — pg_cron-direct per rule 16;
-- target and schedule land in the same migration per rule 17.
DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'community-health-weekly'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'community-health-weekly',
            '45 4 * * 1',
            $cron$SELECT metrics.record_previous_community_health_week();$cron$
        );
    END IF;
END;
$$;