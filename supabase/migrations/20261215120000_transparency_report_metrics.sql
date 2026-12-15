-- t_e98b5dd4: DSA transparency-report generation pipeline — metrics layer.
--
-- DSA Art. 15(1) requires an annual, machine-readable content-moderation
-- report; Art. 15(1)(b) (hosting) requires notices categorised by alleged
-- illegal content, actions taken on them, and the MEDIAN TIME NEEDED FOR
-- TAKING THE ACTION; Art. 15(1)(d) requires internal-complaint counts and
-- decisions; Art. 24(1)(b) (platforms) requires suspension counts; Art. 42
-- sets the VLOP cadence (at least every six months). This migration is the
-- estate's single source of truth for those numbers: one function computes
-- every metric from the enforcement records the estate already keeps, and a
-- snapshot table freezes each period's numbers so the report survives the
-- purges and erasures that delete the underlying content (G7 audit-trail
-- rule; orphan purge 20261214030000).
--
-- Sources (all verified in-tree, no invented surfaces):
--   notices      public.post_reports (listing surface) + public.forum_reports
--                (forum surface) — period-bounded on created_at.
--   takedowns    public.moderation_actions (the DSA Art. 17 statement store,
--                20261215110000 — no backfill before 2026-12-15) +
--                public.forum_moderator_logs (forum enforcement, baseline).
--   complaints   public.appeals (the Art. 20-analogue remedy path,
--                20261214150000 — no backfill before 2026-12-14).
--   suspensions  moderation_actions action_type='user_banned' +
--                forum_moderator_logs user_ban/user_unban/user_mute/
--                user_unmute. (public.blocked_users is deliberately NOT a
--                source: it is member-to-member content blocking, a privacy
--                feature, not a platform suspension.)
--   time-to-action  post_reports resolved_at - created_at; appeals
--                decided_at - created_at. Both bounded by the notice's
--                period membership; a resolution landing after the window
--                still counts for a notice filed inside it (DSA reads the
--                median over the notices, not over the resolutions).
--
-- Honesty rules baked into the output:
--   * authority orders (Art. 15(1)(a)) have NO intake surface in the estate
--     — the report emits recorded_channel=false and nulls, never a fabricated
--     zero.
--   * the Art. 24(1)(b) cause breakdown (manifestly illegal content /
--     unfounded notices / unfounded complaints) is not recorded by any
--     enforcement surface — null + note, not zero.
--   * coverage.first_record per source: periods starting before a source's
--     first record undercount for that source (no backfill exists).
--   * "open_at_generation" reads CURRENT status of period rows — the report
--     says what is open when it is generated, not a historical snapshot of
--     queue state.
--
-- Access: metrics-schema pattern (20261015000000 + 20261207020000): RLS
-- enabled with no policies, no grants to client roles, service_role only.
-- Functions are SECURITY INVOKER (service_role already bypasses RLS; no
-- definer privilege surface to audit) with search_path pinned to '' and
-- every reference schema-qualified (strictest house pattern, 20261215090000).
-- EXECUTE is revoked from PUBLIC (PostgreSQL grants it by default on new
-- functions) and granted to service_role only.
--
-- Cadence: pg_cron records the previous full calendar quarter every quarter
-- (house pattern 20261213000000). Annual and VLOP-semiannual reports are
-- rendered from any window — the generator script (foodshare-backend
-- scripts/generate-transparency-report.ts) calls the same function, so the
-- published numbers and the stored snapshot can never diverge.

CREATE TABLE IF NOT EXISTS metrics.transparency_snapshots (
    period_start timestamptz NOT NULL,
    period_end timestamptz NOT NULL,
    metrics jsonb NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT transparency_snapshots_pkey PRIMARY KEY (period_start, period_end),
    CONSTRAINT transparency_snapshots_window_check CHECK (period_end > period_start)
);

COMMENT ON TABLE metrics.transparency_snapshots IS 'DSA transparency-report snapshots (t_e98b5dd4): one frozen metrics JSONB per reporting window. Upserted by metrics.record_transparency_snapshot(); read by admins/service-role for report rendering. Survives content purges and erasures — the published record outlives the rows it counts.';
COMMENT ON COLUMN metrics.transparency_snapshots.metrics IS 'Output of metrics.compute_transparency_report() for the window; schema_version field inside marks the metric-set version.';

ALTER TABLE metrics.transparency_snapshots ENABLE ROW LEVEL SECURITY;
-- No policies on purpose: service_role (BYPASSRLS) is the only reader/writer,
-- same shape as metrics.alerts (20261015000000). anon/authenticated hold no
-- schema usage beyond the CREATE SCHEMA default and no table privileges.
REVOKE ALL ON TABLE metrics.transparency_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE metrics.transparency_snapshots TO service_role;

CREATE OR REPLACE FUNCTION metrics.compute_transparency_report(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
WITH
-- ── Period inputs: every source bounded on created_at in [p_start, p_end) ──
listing_notices AS (
    SELECT pr.reason, pr.status, pr.moderator_action, pr.created_at, pr.resolved_at
    FROM public.post_reports pr
    WHERE pr.created_at >= p_start AND pr.created_at < p_end
),
forum_notices AS (
    SELECT fr.reason, fr.status, fr.created_at, fr.resolved_at
    FROM public.forum_reports fr
    WHERE fr.created_at >= p_start AND fr.created_at < p_end
),
content_actions AS (
    SELECT ma.action_type, ma.source
    FROM public.moderation_actions ma
    WHERE ma.created_at >= p_start AND ma.created_at < p_end
),
forum_actions AS (
    SELECT fml.action_type
    FROM public.forum_moderator_logs fml
    WHERE fml.created_at >= p_start AND fml.created_at < p_end
),
complaints AS (
    SELECT ap.status, ap.action_type, ap.created_at, ap.decided_at
    FROM public.appeals ap
    WHERE ap.created_at >= p_start AND ap.created_at < p_end
),
-- ── Aggregates (one row each; the final SELECT cross-joins them) ──
base AS (
    SELECT
        (SELECT count(*) FROM listing_notices) AS listings_received,
        (SELECT count(*) FROM forum_notices) AS forum_received,
        (SELECT count(*) FROM listing_notices
          WHERE status IN ('pending', 'ai_reviewed', 'under_review')) AS open_listings,
        (SELECT count(*) FROM forum_notices
          WHERE status IN ('pending', 'under_review')) AS open_forum
),
listing_reasons AS (
    SELECT COALESCE(jsonb_object_agg(reason, n), '{}'::jsonb) AS by_reason
    FROM (SELECT reason, count(*) AS n FROM listing_notices GROUP BY reason) s
),
forum_reasons AS (
    SELECT COALESCE(jsonb_object_agg(reason, n), '{}'::jsonb) AS by_reason
    FROM (SELECT reason, count(*) AS n FROM forum_notices GROUP BY reason) s
),
listing_outcomes AS (
    -- Art. 15(1)(b): actions taken on the notices, by outcome class.
    SELECT COALESCE(jsonb_object_agg(moderator_action, n), '{}'::jsonb) AS by_action
    FROM (SELECT moderator_action, count(*) AS n FROM listing_notices
          WHERE moderator_action IS NOT NULL GROUP BY moderator_action) s
),
forum_outcomes AS (
    -- Forum notices carry their outcome in their own status column.
    SELECT COALESCE(jsonb_object_agg(status, n), '{}'::jsonb) AS by_status
    FROM (SELECT status, count(*) AS n FROM forum_notices GROUP BY status) s
),
action_counts AS (
    SELECT
        count(*) FILTER (WHERE action_type = 'listing_hidden') AS listings_hidden,
        count(*) FILTER (WHERE action_type = 'listing_removed') AS listings_removed,
        count(*) FILTER (WHERE action_type = 'listing_reactivated') AS listings_reactivated,
        count(*) FILTER (WHERE action_type = 'warning_sent') AS warnings_sent,
        count(*) FILTER (WHERE action_type = 'user_banned') AS users_banned,
        count(*) FILTER (WHERE source = 'auto_hide_trigger') AS automated,
        count(*) AS total
    FROM content_actions
),
forum_action_counts AS (
    SELECT
        count(*) FILTER (WHERE action_type = 'post_remove') AS posts_removed,
        count(*) FILTER (WHERE action_type = 'comment_remove') AS comments_removed,
        count(*) FILTER (WHERE action_type = 'post_lock') AS posts_locked,
        count(*) FILTER (WHERE action_type = 'user_ban') AS users_banned,
        count(*) FILTER (WHERE action_type = 'user_unban') AS users_unbanned,
        count(*) FILTER (WHERE action_type = 'user_mute') AS users_muted,
        count(*) FILTER (WHERE action_type = 'user_unmute') AS users_unmuted
    FROM forum_actions
),
appeal_counts AS (
    SELECT
        count(*) AS received,
        count(*) FILTER (WHERE status = 'upheld') AS upheld,
        count(*) FILTER (WHERE status = 'rejected') AS rejected,
        count(*) FILTER (WHERE status = 'closed') AS closed,
        count(*) FILTER (WHERE status IN ('pending', 'under_review')) AS pending_now
    FROM complaints
),
appeal_types AS (
    SELECT COALESCE(jsonb_object_agg(action_type, n), '{}'::jsonb) AS by_action_type
    FROM (SELECT action_type, count(*) AS n FROM complaints GROUP BY action_type) s
),
notice_tta AS (
    SELECT
        ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (resolved_at - created_at))) / 3600.0)::numeric, 2) AS median_hours,
        count(*) FILTER (WHERE resolved_at IS NOT NULL) AS resolved_count,
        count(*) FILTER (WHERE resolved_at IS NULL) AS unresolved_count
    FROM listing_notices
),
appeal_tta AS (
    SELECT
        ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (decided_at - created_at))) / 3600.0)::numeric, 2) AS median_hours,
        count(*) AS decided_count
    FROM complaints
    WHERE decided_at IS NOT NULL
),
coverage AS (
    SELECT
        (SELECT min(created_at) FROM public.post_reports) AS post_reports_first,
        (SELECT min(created_at) FROM public.forum_reports) AS forum_reports_first,
        (SELECT min(created_at) FROM public.moderation_actions) AS moderation_actions_first,
        (SELECT min(created_at) FROM public.forum_moderator_logs) AS forum_logs_first,
        (SELECT min(created_at) FROM public.appeals) AS appeals_first
)
SELECT jsonb_build_object(
    'schema_version', 1,
    'period', jsonb_build_object('start', p_start, 'end', p_end),
    'generated_at', now(),
    'notices', jsonb_build_object(
        'listings_received', b.listings_received,
        'forum_received', b.forum_received,
        'total_received', b.listings_received + b.forum_received,
        'listings_by_reason', lr.by_reason,
        'forum_by_reason', fr.by_reason,
        'actions_taken_on_listing_notices', lo.by_action,
        'forum_notice_outcomes', fo.by_status,
        'open_at_generation', jsonb_build_object('listings', b.open_listings, 'forum', b.open_forum)
    ),
    'content_actions', jsonb_build_object(
        'listings_hidden', ac.listings_hidden,
        'listings_removed', ac.listings_removed,
        'listings_reactivated', ac.listings_reactivated,
        'warnings_sent', ac.warnings_sent,
        'automated_actions', ac.automated,
        'automated_share', CASE WHEN ac.total = 0 THEN NULL
                           ELSE ROUND(ac.automated::numeric / ac.total, 4) END,
        'forum_posts_removed', fa.posts_removed,
        'forum_comments_removed', fa.comments_removed,
        'forum_posts_locked', fa.posts_locked
    ),
    'suspensions', jsonb_build_object(
        'users_banned', ac.users_banned,
        'forum_users_banned', fa.users_banned,
        'forum_users_unbanned', fa.users_unbanned,
        'forum_users_muted', fa.users_muted,
        'forum_users_unmuted', fa.users_unmuted,
        'art24_cause_breakdown', NULL,
        'note', 'DSA Art. 24(1)(b) cause categories (manifestly illegal content / unfounded notices / unfounded complaints) are not recorded by any enforcement surface in the estate; the breakdown is unrecorded, not zero.'
    ),
    'complaints', jsonb_build_object(
        'appeals_received', apc.received,
        'decisions_upheld', apc.upheld,
        'decisions_rejected', apc.rejected,
        'decisions_closed', apc.closed,
        'pending_at_generation', apc.pending_now,
        'by_action_type', at2.by_action_type
    ),
    'time_to_action', jsonb_build_object(
        'notice_median_hours', nta.median_hours,
        'notice_resolved_count', nta.resolved_count,
        'notice_unresolved_count', nta.unresolved_count,
        'appeal_median_hours', ata.median_hours,
        'appeal_decided_count', ata.decided_count
    ),
    'authority_orders', jsonb_build_object(
        'recorded_channel', false,
        'information_orders', NULL,
        'injunctions', NULL,
        'note', 'No intake surface exists for authority orders (DSA Art. 10 / Art. 15(1)(a)) in the estate; values are unrecorded, not zero.'
    ),
    'coverage', jsonb_build_object(
        'post_reports_first_record', cov.post_reports_first,
        'forum_reports_first_record', cov.forum_reports_first,
        'moderation_actions_first_record', cov.moderation_actions_first,
        'forum_moderator_logs_first_record', cov.forum_logs_first,
        'appeals_first_record', cov.appeals_first,
        'note', 'No source carries a backfill before its first record; a reporting window starting earlier undercounts for that source. published reports must restate the coverage fields.'
    )
)
FROM base b, listing_reasons lr, forum_reasons fr, listing_outcomes lo,
     forum_outcomes fo, action_counts ac, forum_action_counts fa,
     appeal_counts apc, appeal_types at2, notice_tta nta, appeal_tta ata,
     coverage cov;
$$;

COMMENT ON FUNCTION metrics.compute_transparency_report(timestamptz, timestamptz) IS 'DSA transparency-report metrics for [p_start, p_end): notices, takedowns, complaints, suspensions, median time-to-action (Art. 15(1)(b)), plus honesty fields for unrecorded categories. Aggregates only — no ids, no contact details, no free text, no IPs. service_role only.';

CREATE OR REPLACE FUNCTION metrics.record_transparency_snapshot(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
INSERT INTO metrics.transparency_snapshots (period_start, period_end, metrics)
VALUES (p_start, p_end, metrics.compute_transparency_report(p_start, p_end))
ON CONFLICT (period_start, period_end)
DO UPDATE SET metrics = EXCLUDED.metrics, generated_at = now()
RETURNING metrics.transparency_snapshots.metrics;
$$;

COMMENT ON FUNCTION metrics.record_transparency_snapshot(timestamptz, timestamptz) IS 'Compute + upsert the snapshot for one reporting window. Idempotent: re-recording a window recomputes in place (corrections are re-computes, not edits of published history — the generator stamps generated_at so a re-record is visible). service_role only.';

CREATE OR REPLACE FUNCTION metrics.record_previous_quarter_snapshot()
RETURNS jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
SELECT metrics.record_transparency_snapshot(
    date_trunc('quarter', now()) - interval '3 months',
    date_trunc('quarter', now())
);
$$;

COMMENT ON FUNCTION metrics.record_previous_quarter_snapshot() IS 'Record the previous full calendar quarter''s snapshot; run by the quarterly pg_cron job and by the generator for quarter windows. service_role only.';

REVOKE ALL ON FUNCTION metrics.compute_transparency_report(timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.record_transparency_snapshot(timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.record_previous_quarter_snapshot() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.compute_transparency_report(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION metrics.record_transparency_snapshot(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION metrics.record_previous_quarter_snapshot() TO service_role;

-- Quarterly snapshot of the previous full calendar quarter (house cron
-- pattern, 20261213000000). Annual/VLOP rendering reads snapshots or calls
-- compute for any window; the cadence below only guarantees the quarterly
-- record accumulates without an operator in the loop.
SELECT cron.schedule(
    'transparency-snapshot-quarterly',
    '15 4 5 1,4,7,10 *',
    $$ SELECT metrics.record_previous_quarter_snapshot() $$
);
