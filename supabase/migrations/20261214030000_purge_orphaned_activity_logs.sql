-- t_b7eb146e: GDPR storage limitation — scheduled purge of orphaned
-- post_activity_logs rows (playbook P2 gap G6, first concrete step).
--
-- Problem: post_activity_logs.post_id / related_post_id are ON DELETE
-- SET NULL, so deleting a post leaves its activity rows behind with no
-- parent — they accumulate forever. A naive "post_id IS NULL" purge is
-- WRONG: InvitationService.logInvitationAnalytics writes pure analytics
-- rows with BOTH post ids NULL (notes 'invitation:count=N:platform=ios'),
-- and web/app post-activity writers always set post_id — so NULL alone
-- cannot distinguish "lost its parent" from "never had one".
--
-- Mechanism (precise, no heuristic at purge time):
-- 1. orphaned_at column — stamped by a BEFORE DELETE trigger on posts for
--    every activity row referencing the deleted post (runs before the FK
--    SET NULL lands), so future orphans are exactly identifiable.
-- 2. One-time backfill stamps pre-existing orphans, conservatively
--    excluding the invitation-analytics marker (if the marker ever drifts,
--    the worst case is losing low-value telemetry at purge time — never
--    user content; documented here on purpose).
-- 3. Daily purge (pg_cron, house pattern) deletes stamped rows whose BOTH
--    post references are NULL after a 7-day grace — recent deletion
--    activity stays queryable for moderation/appeals (t_197f3fa8).
-- Rows with a surviving related post are never purged (they still carry
-- a live reference). Unaffected: live rows, service-role paths, analytics.

ALTER TABLE public.post_activity_logs ADD COLUMN IF NOT EXISTS orphaned_at timestamptz;

CREATE OR REPLACE FUNCTION public.stamp_orphaned_post_activity() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
    UPDATE public.post_activity_logs
       SET orphaned_at = now()
     WHERE post_id = OLD.id OR related_post_id = OLD.id;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS stamp_orphaned_post_activity_before_delete ON public.posts;
CREATE TRIGGER stamp_orphaned_post_activity_before_delete
    BEFORE DELETE ON public.posts
    FOR EACH ROW
    EXECUTE FUNCTION public.stamp_orphaned_post_activity();

-- One-time backfill: tag existing orphans (both references NULL), skipping
-- the invitation-analytics marker written by InvitationService.
UPDATE public.post_activity_logs
   SET orphaned_at = created_at
 WHERE orphaned_at IS NULL
   AND post_id IS NULL
   AND related_post_id IS NULL
   AND (notes IS NULL OR notes NOT LIKE 'invitation:%');

CREATE OR REPLACE FUNCTION public.purge_orphaned_post_activity_logs(p_retention_days integer DEFAULT 7)
    RETURNS bigint
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_count bigint;
BEGIN
    WITH d AS (
        DELETE FROM public.post_activity_logs
         WHERE orphaned_at IS NOT NULL
           AND post_id IS NULL
           AND related_post_id IS NULL
           AND orphaned_at < now() - make_interval(days => p_retention_days)
        RETURNING 1
    )
    SELECT count(*) INTO v_count FROM d;
    RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.purge_orphaned_post_activity_logs(integer) IS
    'GDPR storage limitation (t_b7eb146e): deletes activity-log rows orphaned by post deletion (stamped by the posts BEFORE DELETE trigger, backfilled once for pre-migration rows) whose both post references are NULL, after a retention grace (default 7 days — moderation/appeals may reference recent activity). Invitation-analytics rows (notes invitation:%) are excluded from the backfill and never match once a parent link exists. Run daily via pg_cron: cron.schedule(''purge-orphaned-activity-logs'', ''30 3 * * *'', ''SELECT public.purge_orphaned_post_activity_logs()'').';

SELECT cron.schedule(
    'purge-orphaned-activity-logs',
    '30 3 * * *',
    $$ SELECT public.purge_orphaned_post_activity_logs() $$
);