-- t_ea360599: weekly sweep of SMOKE-marker test listings.
--
-- Background: production smoke runs create listings whose titles carry the
-- SMOKE test-harness marker (capstone t_2f3e8471, 2026-12-12, left three
-- rows — ids 11690/11693/11694 — that survived until the manual purge in
-- t_b5ca9792). The prefix is the marker contract between the test harness
-- and the database: a listing titled with the uppercase token SMOKE is a
-- test row and must not persist. This migration makes the purge standing
-- instead of manual.
--
-- Mechanism (house pattern, cf. purge_orphaned_post_activity_logs in
-- 20261214030000):
-- 1. purge_smoke_test_listings() deletes posts whose post_name matches
--    ^SMOKE([^A-Za-z0-9]|$) — case-sensitive; the SMOKE token followed by
--    a non-alphanumeric character or end of string, so SMOKED/SMOKEALARM/
--    SMOKEY/smoke never match. (Not \b: Postgres ARE has no PCRE-style
--    \b word boundary — \< \> \y are the anchors; the explicit class is
--    self-documenting and keeps the underscore separator matching.)
--    The function RETURNS the deleted ids; pg_cron records the return
--    value in cron.job_run_details, so every purge is auditable after the
--    fact.
-- 2. Weekly schedule, Sunday 04:30 UTC — a quiet hour with no existing
--    job in that slot (Sundays already carry 01:00, 02:00, 03:00 jobs).
--
-- Child-row pipeline: the posts BEFORE DELETE trigger
-- (stamp_orphaned_post_activity, 20261214030000) stamps the deleted post's
-- activity rows, post_activity_logs.post_id is ON DELETE SET NULL, and the
-- daily purge-orphaned-activity-logs job reclaims them after its grace.
-- No RESTRICT foreign keys point at posts.
--
-- Scope boundary: this sweep is the SMOKE marker only. The broader
-- test-listing classes (synthetic titles, profile-as-listing, reviewed ids)
-- stay with the reviewed classifier in
-- supabase/functions/api-v1-products/lib/listing-cleanup-policy.ts and the
-- cleanup-and-repair-listings workflow, which delete only reviewed ids.
--
-- Security: SECURITY DEFINER with an empty search_path pin and fully
-- qualified names (house rule, 20261215090000); EXECUTE revoked from
-- PUBLIC/anon/authenticated — pg_cron runs the job as the scheduling
-- superuser, and no client path needs this function.

CREATE OR REPLACE FUNCTION public.purge_smoke_test_listings()
    RETURNS bigint[]
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
AS $$
DECLARE
    v_ids bigint[];
BEGIN
    WITH d AS (
        DELETE FROM public.posts
         WHERE post_name ~ '^SMOKE([^A-Za-z0-9]|$)'
        RETURNING id
    )
    SELECT array_agg(id) INTO v_ids FROM d;
    RETURN coalesce(v_ids, ARRAY[]::bigint[]);
END;
$$;

COMMENT ON FUNCTION public.purge_smoke_test_listings() IS
    'Weekly test-listing sweep (t_ea360599): deletes posts whose title carries the SMOKE test-harness marker (^SMOKE([^A-Za-z0-9]|$) — case-sensitive, non-alphanumeric or end-of-string after the token) and returns the deleted ids for the pg_cron audit record. Marker contract: smoke runs must prefix test listing titles with SMOKE. Run weekly via pg_cron: cron.schedule(''purge-smoke-test-listings'', ''30 4 * * 0'', ''SELECT public.purge_smoke_test_listings()'').';

REVOKE EXECUTE ON FUNCTION public.purge_smoke_test_listings() FROM PUBLIC, anon, authenticated;

-- Idempotent schedule (house idiom, cf. 20261215080000): unschedule any job
-- already carrying the name, then schedule — safe to apply over its own
-- result and over out-of-band objects.
DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'purge-smoke-test-listings'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'purge-smoke-test-listings',
            '30 4 * * 0',
            $cron$SELECT public.purge_smoke_test_listings();$cron$
        );
    END IF;
END;
$$;
