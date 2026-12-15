-- t_4cc9260c: Risk-scored human review queue (T&S playbook G5 remainder).
--
-- "T&S reviewers see the riskiest listings first; new-account listings
-- always queue regardless of score." (card body)
--
-- Playbook G5 named the ordering signals: (report count, reporter trust,
-- content classifier score). This lands them as ONE scored mechanism:
--
--   * public.listing_risk_score(post_id, new_account_hours) — single source
--     of the score (house one-helper pattern, cf. is_account_old_enough).
--     Deterministic, no external calls, capped at 100:
--       open-report pressure   LEAST(open_reports, 3) * 10        (0-30)
--       trusted flagger open   +20 when any open report carries the D1
--                              snapshot reporter_trusted (DSA Art. 16(3),
--                              20261215130000)
--       credible reporter      +10 when any open reporter clears the
--                              estate 24h bar (is_account_old_enough —
--                              the same helper auto-hide uses)
--       classifier severity    LEAST(max ai_severity_score, 100) / 5   (0-20)
--       unproven author        +20 when the author account is younger
--                              than p_new_account_hours
--     Weights are a documented calibration, not a tuned model: the
--     confidence-tiering lane (t_5a4dbb05) owns re-weighting when a scored
--     classifier exists, and the safety fast path (t_eb3aff75) owns
--     reason-based boosts. Both layer ON TOP of this score; neither forks it.
--     Returns NULL for a listing that does not exist.
--
--   * public.get_risk_scored_review_queue(limit, offset, new_account_hours)
--     — the admin-gated queue (SECURITY DEFINER, is_admin() gate raising
--     like get_moderation_queue; EXECUTE revoked from anon). Membership =
--     listings with >=1 open report (pending/ai_reviewed/under_review —
--     terminal statuses never count) UNION active listings whose author is
--     newer than p_new_account_hours (the card's forced-queue rule).
--     Default window 168h (7 days): the posting trust gate (20261214020000)
--     admits accounts at 24h, so "new" for review purposes means first-week
--     accounts. The window is a parameter, tunable per call without a
--     migration. Hidden listings stay in the queue while their reports are
--     open (auto-hide means PENDING human review); force-queueing is
--     active-only (an owner-deactivated listing is out of circulation).
--     Ordering: risk_score DESC, oldest open report first (FIFO within a
--     score — the SLA lane measures created_at), listing age, post_id as
--     the deterministic tiebreak.
--
-- Consumer note: the web surfaces land via the SLA-dashboard lane
-- (t_4733b426) and the realtime lane (t_1152170d); this migration is the
-- scoring + ordering single source they consume. getPendingReports'
-- ai_severity ordering is left untouched — no live page imports it
-- (verified 2026-12-15: only its own module references it).
--
-- Not here (recorded in the playbook G5 row): classifier-flag hides and
-- report-insert rate limiting — other lanes' remainders.
--
-- Verified 2026-12-15: oracle-corpus contract test
-- supabase/tests/risk_scored_review_queue_contract.sql green on PG 17
-- scratch; catalog.json + database.types.ts regenerated.

-- ── 1. The score ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.listing_risk_score(
    p_post_id bigint,
    p_new_account_hours integer DEFAULT 168
) RETURNS integer
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT LEAST(100,
        -- open-report pressure: 10 per open report, capped at 3 reports
        LEAST(coalesce(agg.open_reports, 0), 3) * 10
        -- DSA trusted-flagger notice among the open reports
      + CASE WHEN coalesce(agg.trusted_reports, 0) > 0 THEN 20 ELSE 0 END
        -- at least one open reporter clears the estate 24h trust bar
      + CASE WHEN coalesce(agg.credible_reports, 0) > 0 THEN 10 ELSE 0 END
        -- classifier severity: existing ai_severity_score (0-100), scaled
      + LEAST(coalesce(agg.max_severity, 0), 100) / 5
        -- unproven author: account younger than the review window
      + CASE WHEN NOT public.is_account_old_enough(p.profile_id, p_new_account_hours)
             THEN 20 ELSE 0 END
    ) AS risk_score
    FROM public.posts p
    LEFT JOIN LATERAL (
        SELECT count(*)                                              AS open_reports,
               count(*) FILTER (WHERE pr.reporter_trusted)           AS trusted_reports,
               count(*) FILTER (WHERE public.is_account_old_enough(pr.reporter_id, 24))
                                                                     AS credible_reports,
               max(pr.ai_severity_score)                             AS max_severity
        FROM public.post_reports pr
        WHERE pr.post_id = p.id
          AND pr.status IN ('pending', 'ai_reviewed', 'under_review')
    ) agg ON true
    WHERE p.id = p_post_id;
    $$;

COMMENT ON FUNCTION public.listing_risk_score(bigint, integer) IS
    'T&S G5 (t_4cc9260c): single source of the listing risk score — open-report pressure (0-30), trusted-flagger notice (+20), credible (24h+) reporter (+10), classifier severity (0-20), unproven author (+20); capped at 100. SECURITY DEFINER, search_path pinned; EXECUTE revoked from client roles — the queue RPC and service-role consumers call it.';

-- ── 2. The queue ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_risk_scored_review_queue(
    p_limit integer DEFAULT 50,
    p_offset integer DEFAULT 0,
    p_new_account_hours integer DEFAULT 168
) RETURNS TABLE(
    post_id bigint,
    post_name text,
    post_type text,
    author_id uuid,
    is_active boolean,
    risk_score integer,
    open_report_count bigint,
    trusted_report_count bigint,
    max_ai_severity integer,
    force_queued boolean,
    first_reported_at timestamp with time zone,
    listing_created_at timestamp with time zone
)
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
    -- Same predicate as the post_reports RLS (baseline) and the SLA lane's
    -- ruling (t_4733b426 F2): is_admin(), nothing softer. Raises like
    -- get_moderation_queue rather than returning an empty set, so a
    -- mis-gated consumer fails loudly.
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Access denied: admin privileges required';
    END IF;

    RETURN QUERY
    SELECT *
    FROM (
        SELECT p.id                                            AS post_id,
               p.post_name,
               p.post_type,
               p.profile_id                                    AS author_id,
               p.is_active,
               public.listing_risk_score(p.id, p_new_account_hours)
                                                               AS risk_score,
               coalesce(o.open_report_count, 0)                AS open_report_count,
               coalesce(o.trusted_report_count, 0)             AS trusted_report_count,
               o.max_ai_severity,
               NOT public.is_account_old_enough(
                   p.profile_id, p_new_account_hours)          AS force_queued,
               o.first_reported_at,
               p.created_at                                    AS listing_created_at
        FROM public.posts p
        LEFT JOIN LATERAL (
            SELECT count(*)                AS open_report_count,
                   count(*) FILTER (WHERE pr.reporter_trusted)
                                           AS trusted_report_count,
                   max(pr.ai_severity_score) AS max_ai_severity,
                   min(pr.created_at)       AS first_reported_at
            FROM public.post_reports pr
            WHERE pr.post_id = p.id
              AND pr.status IN ('pending', 'ai_reviewed', 'under_review')
        ) o ON true
        WHERE coalesce(o.open_report_count, 0) > 0
           OR (p.is_active
               AND NOT public.is_account_old_enough(
                       p.profile_id, p_new_account_hours))
    ) ranked
    -- qualified refs: output column names are variables in a RETURNS TABLE
    -- body, so unqualified ORDER BY names would bind to the NULLs
    ORDER BY ranked.risk_score DESC NULLS LAST,
             ranked.first_reported_at ASC NULLS LAST,
             ranked.listing_created_at ASC,
             ranked.post_id ASC
    LIMIT p_limit
    OFFSET p_offset;
END;
$$;

COMMENT ON FUNCTION public.get_risk_scored_review_queue(integer, integer, integer) IS
    'T&S G5 (t_4cc9260c): admin-gated risk-scored human review queue — listings with open reports UNION active first-week-author listings (forced queue, default 168h window); ordered risk_score DESC then oldest report first. is_admin() gate raises for non-admins.';

-- ── 3. Backing index ────────────────────────────────────────────────────────
-- The queue and the score aggregate open reports per listing; the partial
-- index keeps that scan proportional to open reports, not table size.

CREATE INDEX IF NOT EXISTS idx_post_reports_open_post
    ON public.post_reports (post_id)
    WHERE status IN ('pending', 'ai_reviewed', 'under_review');

-- ── 4. Grants (house pattern, 20261215090000) ──────────────────────────────
-- Score helper: internal — only the queue RPC (owner) and service_role
-- consumers. Queue RPC: callable by authenticated admins through the
-- internal is_admin() gate; anon holds nothing.

REVOKE EXECUTE ON FUNCTION public.listing_risk_score(bigint, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listing_risk_score(bigint, integer)
    TO service_role;

GRANT EXECUTE ON FUNCTION public.get_risk_scored_review_queue(integer, integer, integer)
    TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_risk_scored_review_queue(integer, integer, integer)
    FROM PUBLIC, anon;