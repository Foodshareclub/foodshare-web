-- t_eaa55480: Realtime abuse guard — payload caps, write-path flood gates,
-- chat RPC authorization.
--
-- Surface (audited 2026-12-17): the Realtime broadcast sources are DB writes,
-- because postgres_changes deliveries are filtered by the SUBSCRIBER's RLS:
--   * room_participants INSERT — delivered to the sender only (the SELECT
--     policy "Participants can view messages" is profile_id = auth.uid());
--     the cross-user delivery path is the rooms.last_message UPDATE.
--   * rooms UPDATE (last_message) — delivered to sharer + requester
--     ("all-rooms", "unread-count-<uid>", app rooms:<uid> channels).
--   * presence channels (presence:<room>, online-status) — public, no
--     channel-level authorization; guarded only by Realtime tenant limits
--     (operator side — see docs/REALTIME_ABUSE_GUARD_2026-12-17.md).
-- Every subscriber of a channel therefore receives whatever a write puts on
-- the wire, so the write path is the choke point this migration gates.
--
-- Guards (all role-independent: triggers fire for web RLS writes, app
-- direct writes, RPCs and service role alike — the chat_contact_gate
-- precedent, 20261215210000):
--   1. Payload caps — CHECK constraints bound the row size every broadcast
--      carries (postgres_changes payloads are whole rows): chat text 8 KiB,
--      image URL 2 KiB, rooms.last_message 8 KiB. NOT VALID + VALIDATE:
--      an existing violating row fails the migration closed; find offenders
--      first with:
--        SELECT id FROM public.room_participants WHERE octet_length(text) > 8192;
--        SELECT id FROM public.room_participants WHERE octet_length(image) > 2048;
--        SELECT id FROM public.rooms WHERE octet_length(last_message) > 8192;
--   2. Flood gates — server-side minute-bucket counters (client-writable
--     timestamps are NOT a safe window source; a backdated timestamp would
--     empty a now()-based count):
--        chat_message_flood_gate  BEFORE INSERT room_participants:
--          20 messages/user/room/min (atomic per-row upsert) and
--          60 messages/user/min across rooms (summed best-effort — the
--          per-room cap is the atomic one; concurrent multi-room inserts
--          can race the sum by one).
--        rooms_last_message_flood_gate BEFORE UPDATE OF last_message rooms:
--          30 updates/room/min (bounds the cross-user broadcast + the
--          notify_new_room_message email path).
--     Counter tables are trigger-internal state: RLS enabled, no policies,
--     no grants — only the SECURITY DEFINER trigger functions (owner) touch
--     them. Deviation from the invoker posture of chat_contact_gate: that
--     gate reads USER data (rooms, forum_user_stats) and stays invoker for
--     honesty; these counters hold no user content, and an invoker trigger
--     would need anon/authenticated grants on state tables that must not be
--     writable by clients.
--   3. update_room_last_message authorization — the RPC was SECURITY
--     DEFINER with no membership check and default PUBLIC EXECUTE: any
--     account (or anon, via PostgREST rpc()) could overwrite ANY room's
--     last_message with arbitrary text — bypassing the chat contact trust
--     gate (which guards room_participants only) and firing
--     notify_new_room_message per call (email spam to the other party).
--     Fix: caller must be the sender (auth.uid() = p_sent_by) AND a room
--     participant (sharer/requester); service_role (JWT role claim) keeps
--     the bypass for edge/cron callers. Signature unchanged.
--
-- Flood test: supabase/tests/realtime_abuse_guard_contract.sql via
-- bun run test:realtime-abuse:db (scripts/test-realtime-abuse-guard.ts).

-- 1. Payload caps -----------------------------------------------------------

ALTER TABLE public.room_participants
  ADD CONSTRAINT room_participants_text_octet_cap
  CHECK (octet_length(text) <= 8192) NOT VALID;

ALTER TABLE public.room_participants
  ADD CONSTRAINT room_participants_image_octet_cap
  CHECK (octet_length(image) <= 2048) NOT VALID;

ALTER TABLE public.rooms
  ADD CONSTRAINT rooms_last_message_octet_cap
  CHECK (octet_length(last_message) <= 8192) NOT VALID;

ALTER TABLE public.room_participants
  VALIDATE CONSTRAINT room_participants_text_octet_cap;
ALTER TABLE public.room_participants
  VALIDATE CONSTRAINT room_participants_image_octet_cap;
ALTER TABLE public.rooms
  VALIDATE CONSTRAINT rooms_last_message_octet_cap;

-- 2. Flood gates --------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.chat_flood_counters (
  profile_id uuid NOT NULL,
  room_id uuid NOT NULL,
  window_start timestamptz NOT NULL,
  msg_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, room_id, window_start)
);

CREATE TABLE IF NOT EXISTS public.rooms_last_message_flood_counters (
  room_id uuid NOT NULL,
  window_start timestamptz NOT NULL,
  update_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, window_start)
);

ALTER TABLE public.chat_flood_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms_last_message_flood_counters ENABLE ROW LEVEL SECURITY;

-- These are server-side flood counters written only by the SECURITY DEFINER
-- trigger functions below. No client role may read or write them.
REVOKE ALL ON TABLE public.chat_flood_counters FROM anon, authenticated, PUBLIC;
REVOKE ALL ON TABLE public.rooms_last_message_flood_counters FROM anon, authenticated, PUBLIC;

CREATE OR REPLACE FUNCTION public.enforce_chat_message_flood()
RETURNS trigger
LANGUAGE plpgsql
-- SECURITY DEFINER: touches only trigger-internal counter state (see header).
SET search_path TO ''
AS $function$
DECLARE
    v_bucket timestamptz := date_trunc('minute', now());
    v_room uuid := COALESCE(NEW.room_id, '00000000-0000-0000-0000-000000000000'::uuid);
    v_room_count integer;
    v_user_total integer;
BEGIN
    -- Bounded stale-bucket cleanup on the PK prefix (per sender).
    DELETE FROM public.chat_flood_counters
     WHERE profile_id = NEW.profile_id
       AND window_start < v_bucket - interval '10 minutes';

    INSERT INTO public.chat_flood_counters (profile_id, room_id, window_start, msg_count)
    VALUES (NEW.profile_id, v_room, v_bucket, 1)
    ON CONFLICT (profile_id, room_id, window_start)
    DO UPDATE SET msg_count = public.chat_flood_counters.msg_count + 1
    RETURNING msg_count INTO v_room_count;

    IF v_room_count > 20 THEN
        RAISE EXCEPTION 'Too many messages in this chat — slow down and try again in a minute.'
            USING ERRCODE = '23514';
    END IF;

    SELECT COALESCE(SUM(msg_count), 0) INTO v_user_total
      FROM public.chat_flood_counters
     WHERE profile_id = NEW.profile_id
       AND window_start = v_bucket;

    IF v_user_total > 60 THEN
        RAISE EXCEPTION 'Too many messages across chats — slow down and try again in a minute.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_rooms_last_message_flood()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_bucket timestamptz := date_trunc('minute', now());
    v_count integer;
BEGIN
    DELETE FROM public.rooms_last_message_flood_counters
     WHERE room_id = NEW.id
       AND window_start < v_bucket - interval '10 minutes';

    INSERT INTO public.rooms_last_message_flood_counters (room_id, window_start, update_count)
    VALUES (NEW.id, v_bucket, 1)
    ON CONFLICT (room_id, window_start)
    DO UPDATE SET update_count = public.rooms_last_message_flood_counters.update_count + 1
    RETURNING update_count INTO v_count;

    IF v_count > 30 THEN
        RAISE EXCEPTION 'This chat is updating too quickly — slow down and try again in a minute.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

-- Production may already carry triggers from an out-of-band application
-- (the chat_contact_gate wave's shape), so drop first — safe on both states.
DROP TRIGGER IF EXISTS chat_message_flood_gate ON public.room_participants;

CREATE TRIGGER chat_message_flood_gate
    BEFORE INSERT
    ON public.room_participants
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_chat_message_flood();

DROP TRIGGER IF EXISTS rooms_last_message_flood_gate ON public.rooms;

CREATE TRIGGER rooms_last_message_flood_gate
    BEFORE UPDATE OF last_message
    ON public.rooms
    FOR EACH ROW
    WHEN (NEW.last_message IS DISTINCT FROM OLD.last_message)
    EXECUTE FUNCTION public.enforce_rooms_last_message_flood();

-- 3. update_room_last_message authorization -----------------------------------

CREATE OR REPLACE FUNCTION public.update_room_last_message(p_room_id uuid, p_message text, p_sent_by uuid)
RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text := COALESCE(
        NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
BEGIN
    -- service_role (edge functions, crons) keeps the pre-guard bypass.
    IF v_role <> 'service_role' THEN
        IF v_uid IS NULL OR v_uid <> p_sent_by THEN
            RAISE EXCEPTION 'update_room_last_message: callers must send as themselves'
                USING ERRCODE = '42501';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM public.rooms
             WHERE id = p_room_id
               AND (sharer = v_uid OR requester = v_uid)
        ) THEN
            RAISE EXCEPTION 'update_room_last_message: callers are not participants of this room'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    UPDATE rooms
    SET
        last_message = p_message,
        last_message_time = NOW(),
        last_message_sent_by = p_sent_by
    WHERE id = p_room_id;
END;
$function$;