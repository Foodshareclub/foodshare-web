-- Make Supabase Realtime actually deliver chat events, and make the message
-- table readable by the room's participants.
--
-- Why: web (useUnifiedChat) and the app (SupabaseMessagingRepository+Realtime)
-- already subscribe via postgres_changes on public.room_participants, but
-- (1) no migration had ever added the chat tables to the supabase_realtime
-- publication, so the Realtime server never broadcast their changes, and
-- (2) the only SELECT policy on room_participants was own-row
-- (auth.uid() = profile_id); Realtime applies RLS to subscribers, so the
-- recipient could not receive -- or read -- the sender's rows. Neither client
-- polls; messages only surfaced on a manual refresh. This migration is the
-- delivery fix for both clients.
--
-- Scope: publication membership (idempotent, publication created when the
-- platform surface does not provide it -- stock PostgreSQL has no
-- supabase_realtime); REPLICA IDENTITY FULL on rooms so UPDATE events carry
-- the full row for room-list/unread subscribers; and a participant-scoped
-- SELECT policy (TO authenticated) letting both room members read the room's
-- messages. Privacy is preserved: only the room's sharer/requester pass the
-- EXISTS check, and anon is excluded by the role grant. The existing own-row
-- policy is untouched; permissive policies OR, so visibility becomes
-- own rows OR messages of rooms the caller participates in.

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
      AND tablename = 'room_participants'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.room_participants;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'rooms'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rooms;
  END IF;
END
$$;

-- 2. Full-row UPDATE events for the room-list/unread subscribers (web
-- subscribeToAllRooms, app rooms channel). INSERT events already carry the
-- full new row; this covers UPDATE/DELETE old-record completeness.
ALTER TABLE public.rooms REPLICA IDENTITY FULL;

-- 3. Participant-scoped message reads. Drop-then-create matches the corpus
-- convention and keeps the migration re-appliable.
DROP POLICY IF EXISTS "Room participants can view room messages" ON public.room_participants;
CREATE POLICY "Room participants can view room messages"
ON public.room_participants
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.rooms
    WHERE rooms.id = room_participants.room_id
      AND (rooms.sharer = (SELECT auth.uid()) OR rooms.requester = (SELECT auth.uid()))
  )
);