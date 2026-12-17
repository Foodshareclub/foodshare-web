-- Make Supabase Realtime deliver moderation-queue events for post_reports.
--
-- Why: the moderator queue (web getPendingReports over public.post_reports)
-- only refreshes on page load; a new report is invisible to moderators until
-- they reload. The web admin queue client subscribes via postgres_changes on
-- public.post_reports, but (1) no migration had ever added post_reports to
-- the supabase_realtime publication, so the Realtime server never broadcast
-- its changes, and (2) UPDATE events (AI tiering, moderator resolution) would
-- carry only the primary key under the default replica identity, leaving
-- subscribers unable to re-sort or remove rows. This migration is the
-- delivery fix; the role gate is the pre-existing SELECT policy.
--
-- Role gate: "Users can view own reports or admins all"
-- (reporter_id = auth.uid() OR public.is_admin(), baseline.sql) is the
-- channel's gate -- Realtime applies RLS to subscribers, so a moderator
-- receives every row and a plain user receives only their own. No new policy
-- is added; the existing one already restricts the channel exactly as the
-- queue requires. Anon stays excluded by the absence of a table grant.
--
-- Scope: publication membership (idempotent, publication created when the
-- platform surface does not provide it -- stock PostgreSQL has no
-- supabase_realtime) and REPLICA IDENTITY FULL on post_reports so UPDATE
-- events carry the full row (status transitions pending -> ai_reviewed ->
-- resolved must be visible to the queue without a follow-up read).
-- forum_moderation_queue / moderation_queue are deliberately untouched:
-- dormant tables with no producer (trust-safety playbook G5).

-- 1. Publication membership (idempotent re-apply).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'post_reports'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.post_reports;
  END IF;
END
$$;

-- 2. Full-row UPDATE events for the moderation queue. INSERT events already
-- carry the full new row; this covers UPDATE/DELETE old-record completeness
-- (AI tiering updates severity/status; moderators resolve in place).
ALTER TABLE public.post_reports REPLICA IDENTITY FULL;