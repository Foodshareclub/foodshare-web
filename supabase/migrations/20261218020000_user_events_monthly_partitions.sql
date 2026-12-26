-- t_d5f912b3: user_events partition gap — the funnel table has been dead
-- since 2026-02.
--
-- Evidence (verifier t_08666d7e): public.user_events is RANGE-partitioned on
-- created_at, but the baseline (20260128195318) attaches only 2025_12,
-- 2026_01 and 2026_02, and no migration or pg_cron job has ever created
-- another. There is no DEFAULT partition, so every insert whose created_at
-- falls outside [2025-12-01, 2026-03-01) -08 fails with "no partition of
-- relation user_events found for row" — user_events has held 0 rows since.
--
-- Known adjacent defect, out of this card's scope: the api-v1-metrics
-- handlers (lib/handlers/track-events.ts) call the track_user_activity RPC
-- first and short-circuit on its error, and that RPC has failed on every
-- call since 20261108260000_drop_dead_columns dropped the user_activity_summary
-- columns its body names — a documented, fixture-pinned product decision
-- (20261125005000 header; scripts/fixtures/function-write-columns-pinned.json).
-- The partition gap fixed here is the second, independent cause of dead
-- events; the direct user_events insert and the track_user_event RPC were
-- verified persisting on a disposable PG17 corpus replay.
--
-- This migration:
--   1. adds ensure_user_events_partitions(p_from_month, p_through_month),
--      the idempotent partition builder. Each partition is created with
--      PARTITION OF user_events, which mirrors the parent's partitioned PK
--      (id, created_at) and both per-partition btree indexes (event_type,
--      created_at DESC) and (user_id, event_type, created_at DESC) as local
--      indexes attached to the same parent indexes the baseline's use —
--      verified shape-identical to user_events_2026_02 on a disposable PG17
--      corpus replay, so no explicit PK/index DDL belongs here (an explicit
--      ADD CONSTRAINT PRIMARY KEY collides with the mirrored one). What
--      PARTITION OF does NOT do, the migration adds: RLS with the
--      20260209000002 insert/select policy pair (the baseline's third,
--      service_role-scoped policy was dropped estate-wide as dead by
--      20261108240000), and the 20261127230000 grant containment
--      re-applied — new tables re-inherit GRANT ALL from the 20260812225000
--      default privileges, and TRUNCATE bypasses RLS, so the revoke is
--      load-bearing, not cosmetic. Bounds use the baseline's fixed -08
--      convention ('YYYY-MM-01 00:00:00-08') so partitions tile contiguously
--      with 2025_12..2026_02 and ATTACH never overlaps.
--   2. backfills the gap with an explicit window (2026-03-01 through
--      2026-12-01 inclusive) so the oracle replay stays deterministic — the
--      catalog must not depend on the date a replay happens to run on.
--   3. schedules the daily pg_cron job that calls the function with no args
--      (current -08-anchored month plus the next two). Two months of slack
--      absorb a missed cron cycle; the 07:00 UTC slot fires at 23:00 PST the
--      previous day, so next month's partition always exists before the first
--      PST insert of that month can arrive.
--
-- Idempotent end to end (test-migration-reapply): CREATE OR REPLACE, the
-- to_regclass guard, and the unschedule-by-jobname DO-block (house idiom,
-- cf. 20261215080000 / 20261215100000).

-- ---------------------------------------------------------------------------
-- 1. The partition builder.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ensure_user_events_partitions(
    p_from_month date DEFAULT NULL,
    p_through_month date DEFAULT NULL
)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
    -- The -08 wall clock the partition bounds use, anchored the same way so
    -- "current month" always means the month whose partition tiling contains
    -- now(), independent of the server timezone.
    v_anchor timestamp := (now() AT TIME ZONE 'UTC') - interval '8 hours';
    v_start date := coalesce(p_from_month, date_trunc('month', v_anchor)::date);
    v_stop date := coalesce(
        p_through_month,
        (date_trunc('month', v_anchor) + interval '2 month')::date
    );
    v_m date;
    v_name text;
    v_from text;
    v_to text;
    v_created text[] := ARRAY[]::text[];
BEGIN
    v_m := v_start;
    WHILE v_m <= v_stop LOOP
        v_name := 'user_events_' || to_char(v_m, 'YYYY') || '_' || to_char(v_m, 'MM');
        v_from := to_char(v_m, 'YYYY-MM') || '-01 00:00:00-08';
        v_to := to_char(v_m + interval '1 month', 'YYYY-MM') || '-01 00:00:00-08';

        IF to_regclass('public.' || v_name) IS NULL THEN
            -- PARTITION OF mirrors the parent's partitioned PK (id,
            -- created_at) and both per-partition btree indexes as local
            -- indexes attached to the same parent indexes the baseline's
            -- use; an explicit ADD CONSTRAINT PRIMARY KEY would collide
            -- with the mirrored one. Columns are inherited from the parent.
            EXECUTE format(
                'CREATE TABLE public.%I PARTITION OF public.user_events FOR VALUES FROM (%L) TO (%L)',
                v_name, v_from, v_to);
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_name);
            -- The 20260209000002 insert/select pair only: the third baseline
            -- policy ("Service role full access", TO service_role) was dropped
            -- estate-wide by 20261108240000 as dead — service_role is
            -- BYPASSRLS, so a role-scoped policy on it never fires. New
            -- partitions match the current shape (cf. user_events_2026_02).
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)))',
                v_name || '_insert', v_name);
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR SELECT USING ((user_id = ( SELECT auth.uid() AS uid)))',
                v_name || '_select', v_name);
            -- One-shot containment revokes do not follow new tables; re-apply
            -- per partition (cf. 20261127230000 phase0).
            EXECUTE format(
                'REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.%I FROM anon, authenticated',
                v_name);

            v_created := v_created || v_name;
        END IF;

        v_m := (v_m + interval '1 month')::date;
    END LOOP;

    RETURN v_created;
END;
$fn$;

COMMENT ON FUNCTION public.ensure_user_events_partitions(date, date) IS
    'Monthly partition maintenance for public.user_events (t_d5f912b3): creates every missing monthly partition from p_from_month through p_through_month inclusive (first-of-month dates; NULL defaults cover the current -08-anchored month plus the next two). Returns the partition names created, empty when nothing was missing — the pg_cron run details are the audit record. Each partition matches the current baseline shape: PARTITION OF user_events on created_at (mirroring the partitioned PK and both btree indexes), RLS with the insert/select policy pair, and the 20261127230000 grant containment re-applied. Bounds use the baseline fixed -08 convention so partitions tile contiguously. Run daily via pg_cron: cron.schedule(''ensure-user-events-partitions'', ''0 7 * * *'', ''SELECT public.ensure_user_events_partitions()'').';

REVOKE EXECUTE ON FUNCTION public.ensure_user_events_partitions(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_user_events_partitions(date, date) TO postgres, service_role;

-- ---------------------------------------------------------------------------
-- 2. Backfill the gap: 2026_03 through 2026_12 (the months between the last
--    attached partition and the month this migration was authored). Explicit
--    window, not the function defaults, so a corpus replay on any date
--    produces the same catalog.
-- ---------------------------------------------------------------------------

SELECT public.ensure_user_events_partitions(date '2026-03-01', date '2026-12-01');

-- ---------------------------------------------------------------------------
-- 3. pg_cron: daily top-up (house idiom, cf. 20261215080000: unschedule by
--    jobname first, then schedule — safe to apply over its own output).
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'ensure-user-events-partitions'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'ensure-user-events-partitions',
            '0 7 * * *',
            $cron$SELECT public.ensure_user_events_partitions();$cron$
        );
    END IF;
END;
$$;