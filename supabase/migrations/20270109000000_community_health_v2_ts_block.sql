-- t_c1bdfd7c: Community health schema_version 2 — T&S block (enforcement
-- action rate, time-to-first-response, repeat-offender rate).
--
-- Problem: the v1 weekly snapshot (20261216040000) counts enforcement
-- volume, resolution latency, and appeal reversal, but cannot answer the
-- trust-and-safety questions: how often reports actually produce
-- enforcement, how fast the first response lands, and how often moderated
-- users reoffend. The decision record (t_70c61a86, metrics M6/M7/M8) fixes
-- the formulas; this migration adds them as additive JSONB blocks inside
-- the reserved schema_version-2 envelope (20261222000000:36-38;
-- t_1ded5e3e D1/D2: ONE bump 1->2 covers both blocks, additive,
-- first-to-land owns the bump). The food_safety sibling had NOT landed at
-- build time (corpus grep, 2026-12-23), so this lane takes the bump; a
-- later food_safety block stays ADDITIVE within v2 and must not bump past 2.
--
-- Sources (the same enforcement records as v1 — no invented surfaces):
--   enforcement:      public.post_reports.moderator_action
--                     (baseline:31252 check), public.forum_reports.status
--                     (baseline:29677 check); filings bounded on
--                     created_at in [p_start, p_end).
--   first_response:   public.moderation_actions.related_report_id ->
--                     post_reports.id (FK, 20261215110000:69);
--                     public.forum_moderator_logs with target_type='report'
--                     and target_id = report id (text) (baseline:29238).
--   repeat_offenders: public.forum_moderator_logs.target_profile_id +
--                     action_type in {user_ban, user_mute, user_warn}.
--
-- Honesty rules baked into the output (v1 rules extended, not replaced):
--   * per-surface rates use their own denominator (Simpson rule,
--     20261216040000:19-24);
--   * rates and percentiles are NULL when the denominator/numerator is
--     empty — never a fabricated zero; supporting counts are honest zeros;
--   * enforcement sets are exact: listing {warning_sent, post_hidden,
--     post_removed, user_banned}; forum {resolved_removed,
--     resolved_warning}. 'dismissed' and NULL moderator_action (listing)
--     and 'resolved_no_action'/'dismissed' (forum) are outcomes, not
--     enforcement;
--   * first_response is a LOWER BOUND on the listing side — dismissals
--     record no moderation_actions row (write sources 20261215110000:10-18
--     are enforcement outcomes only); the forum side is NULL until a
--     production writer for forum_moderator_logs lands (none exists —
--     only contract fixtures insert into it). Fields present, not skipped;
--   * repeat_offenders is forum-scope only — the listing repeat-offender
--     rate is schema-blocked (moderation_actions has no target-user
--     column, 20261215110000:38-55); recorded as an open remainder, not
--     silently dropped;
--   * v1 fields stay byte-identical; the v2 blocks are additive. The v1
--     coverage block is kept as-is (it already carries the first-record
--     stamps the new blocks reference).
--
-- Rounding: rates ROUND(...,4) (reversal_rate precedent, 20261216040000);
-- hour percentiles ROUND(...,2) (latency precedent).
--
-- Access: unchanged metrics-schema pattern (20261015000000 +
-- 20261215120000): SECURITY INVOKER, search_path pinned to '', every
-- reference schema-qualified, EXECUTE revoked from PUBLIC and granted to
-- service_role only (re-declared here so the privilege shape is explicit
-- for this object). Aggregates only — no ids, no contact details, no free
-- text, no IPs.

CREATE OR REPLACE FUNCTION metrics.compute_community_health(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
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
-- ── v2 T&S window inputs (additive; the v1 CTEs above are untouched) ──
listing_enforcement AS (
    SELECT
        count(*) FILTER (WHERE moderator_action IN ('warning_sent', 'post_hidden', 'post_removed', 'user_banned')) AS enforced,
        count(*) AS notices
    FROM public.post_reports
    WHERE created_at >= p_start AND created_at < p_end
),
forum_enforcement AS (
    SELECT
        count(*) FILTER (WHERE status IN ('resolved_removed', 'resolved_warning')) AS enforced,
        count(*) AS notices
    FROM public.forum_reports
    WHERE created_at >= p_start AND created_at < p_end
),
listing_first_actions AS (
    SELECT ma.related_report_id, min(ma.created_at) AS first_action_at
    FROM public.moderation_actions ma
    WHERE ma.related_report_id IS NOT NULL
    GROUP BY ma.related_report_id
),
listing_first_response AS (
    SELECT
        count(*) AS n,
        ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (f.first_action_at - r.created_at))) / 3600.0)::numeric, 2) AS median_hours,
        ROUND((percentile_cont(0.9) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (f.first_action_at - r.created_at))) / 3600.0)::numeric, 2) AS p90_hours
    FROM public.post_reports r
    JOIN listing_first_actions f ON f.related_report_id = r.id
    WHERE r.created_at >= p_start AND r.created_at < p_end
),
forum_first_responses AS (
    SELECT
        count(*) AS n,
        ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (f.first_log_at - r.created_at))) / 3600.0)::numeric, 2) AS median_hours,
        ROUND((percentile_cont(0.9) WITHIN GROUP (ORDER BY
            EXTRACT(EPOCH FROM (f.first_log_at - r.created_at))) / 3600.0)::numeric, 2) AS p90_hours
    FROM public.forum_reports r
    JOIN (
        SELECT fml.target_id, min(fml.created_at) AS first_log_at
        FROM public.forum_moderator_logs fml
        WHERE fml.target_type = 'report'
        GROUP BY fml.target_id
    ) f ON f.target_id = r.id::text
    WHERE r.created_at >= p_start AND r.created_at < p_end
),
forum_offender_targets AS (
    SELECT
        target_profile_id,
        bool_or(created_at >= p_start AND created_at < p_end) AS in_window,
        bool_or(created_at < p_start) AS has_pre_window_action
    FROM public.forum_moderator_logs
    WHERE target_profile_id IS NOT NULL
      AND action_type IN ('user_ban', 'user_mute', 'user_warn')
    GROUP BY target_profile_id
),
forum_repeat AS (
    SELECT
        count(*) FILTER (WHERE in_window) AS offenders_total,
        count(*) FILTER (WHERE in_window AND has_pre_window_action) AS repeat_offenders
    FROM forum_offender_targets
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
    'schema_version', 2,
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
    ),
    'enforcement', jsonb_build_object(
        'listing_enforcement_rate',
            CASE WHEN le.notices = 0 THEN NULL
                 ELSE ROUND(le.enforced::numeric / le.notices, 4) END,
        'forum_enforcement_rate',
            CASE WHEN fe.notices = 0 THEN NULL
                 ELSE ROUND(fe.enforced::numeric / fe.notices, 4) END,
        'listing_enforced', le.enforced,
        'listing_notices', le.notices,
        'forum_enforced', fe.enforced,
        'forum_notices', fe.notices,
        'note', 'Per-surface enforcement rates use each surface''s own denominator (Simpson rule, 20261216040000). Enforcement sets are exact: listing moderator_action in warning_sent/post_hidden/post_removed/user_banned; forum status in resolved_removed/resolved_warning. dismissed and no-action outcomes are not enforcement. Rates are NULL when the surface has no notices in the window.'
    ),
    'first_response', jsonb_build_object(
        'listing_first_action_median_hours', lfr.median_hours,
        'listing_first_action_p90_hours', lfr.p90_hours,
        'listing_first_action_count', lfr.n,
        'forum_first_response_median_hours', ffr.median_hours,
        'forum_first_response_p90_hours', ffr.p90_hours,
        'forum_first_response_count', ffr.n,
        'note', 'Lower bound: only reports with at least one recorded action count; dismissals record no moderation_actions row (write sources 20261215110000 are enforcement outcomes only). Hours = first action stamp minus filing stamp. Forum side reads forum_moderator_logs (target_type=''report'') and is NULL until a production writer lands (none exists). coverage.moderation_actions_first_record bounds the listing side.'
    ),
    'repeat_offenders', jsonb_build_object(
        'forum_repeat_offender_rate',
            CASE WHEN fro.offenders_total = 0 THEN NULL
                 ELSE ROUND(fro.repeat_offenders::numeric / fro.offenders_total, 4) END,
        'forum_offenders_total', fro.offenders_total,
        'forum_repeat_offenders', fro.repeat_offenders,
        'note', 'Forum scope only: the listing repeat-offender rate is schema-blocked (moderation_actions carries no target-user column, 20261215110000). Repeat = a user-level action (user_ban/user_mute/user_warn) in the window AND at least one such action before the window start. NULL until a forum_moderator_logs writer lands.'
    )
)
FROM agg a, coverage c, listing_enforcement le, forum_enforcement fe,
     listing_first_response lfr, forum_first_responses ffr, forum_repeat fro;
$$;

COMMENT ON FUNCTION metrics.compute_community_health(timestamptz, timestamptz) IS 'Community health metrics for [p_start, p_end): reports per 1k posts per surface, moderation latency (notice resolution + appeal decision, median and p90), appeal reversal rate, plus coverage honesty fields. schema_version 2 adds the T&S block: per-surface enforcement action rate, time-to-first-response (listing lower bound; forum NULL until a writer lands), and forum repeat-offender rate (t_c1bdfd7c). Aggregates only — no ids, no contact details, no free text, no IPs. service_role only.';

-- Privilege shape re-declared for the replaced object (CREATE OR REPLACE
-- preserves the ACL; the re-declaration keeps it explicit and idempotent).
REVOKE ALL ON FUNCTION metrics.compute_community_health(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.compute_community_health(timestamptz, timestamptz) TO service_role;