-- t_8eae981a: reveal-moment notifications for blind exchange reviews.
--
-- Companion to 20261215220000_exchange_reviews_blind_reveal.sql. That
-- migration deliberately fires NO notification on first submission (a
-- "you got a review" ping would leak the blind review's existence). This
-- one notifies only at the reveal moment, from the two moments a room can
-- become revealed:
--
--   1. Mutuality flip — AFTER INSERT on exchange_reviews: when this insert
--      sees exchange_review_is_revealed() true AND the room now holds both
--      rows (the counterpart existed), notify both participants once.
--   2. Window expiry — a daily pg_cron sweep: rooms whose first submission
--      is >72h old and not yet reveal-notified get both participants
--      notified once. Pure-SQL sweep = pg_cron-direct per Rule 16 (no edge
--      function, no services/ job-worker leg).
--
-- Single source for the reveal predicate: both paths call
-- exchange_review_is_revealed(); neither re-implements the 72h/mutuality
-- rule. The sweep's `min(created_at) <= now() - interval '72 hours'` is the
-- card's candidate anchor (when to start looking), not a second copy of the
-- rule — the predicate still decides.
--
-- Sent-state ledger: exchange_review_notifications, one row per (room,
-- recipient), PK = the race-safe dedupe gate. Both the trigger and the
-- sweep insert ledger rows ON CONFLICT DO NOTHING and notify only when the
-- row was actually inserted, so:
--   - never twice per room per user (unique constraint serialises even two
--     concurrent mutuality flips — the loser's insert conflicts and sends
--     nothing);
--   - idempotent on re-run (the sweep's second pass finds no candidate);
--   - the notification itself carries room_id (first-class column + data
--     marker), so the gate is also visible from the notifications side.
--
-- Type: 'review_received' — the closest existing value in the live
-- user_notifications.type CHECK constraint. A new enum value would need a
-- constraint migration plus the web's hand-maintained type union; the card
-- does not ask for one, and the data marker distinguishes reveal
-- notifications from listing reviews.
--
-- Known narrow window (accepted by the card's design): if both sides submit
-- in concurrent transactions whose triggers both run before either commits,
-- neither sees the counterpart and neither notifies; the 72h sweep is the
-- backstop. The ledger makes that backstop sufficient.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS / CREATE OR REPLACE; the cron
-- schedule uses the 20261215080000 unschedule-by-jobname idiom.

-- ---------------------------------------------------------------------------
-- 1. Sent-state ledger.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.exchange_review_notifications (
    room_id uuid NOT NULL,
    recipient_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT exchange_review_notifications_pkey PRIMARY KEY (room_id, recipient_id),
    CONSTRAINT exchange_review_notifications_room_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE,
    CONSTRAINT exchange_review_notifications_recipient_fkey FOREIGN KEY (recipient_id) REFERENCES public.profiles(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.exchange_review_notifications IS 'Sent-state ledger for exchange-review reveal notifications: exactly one row per (room, participant), written by the mutuality trigger and the daily reveal sweep. The PK is the race-safe dedupe gate — a notification is only sent when its ledger row was actually inserted.';

-- RLS on, zero policies: default-deny for anon/authenticated (the
-- webhook_delivery_log shape, 20261215080000). Default privileges hand
-- client roles every privilege on new public tables, so revoke explicitly.
ALTER TABLE public.exchange_review_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.exchange_review_notifications FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Shared notify pair: ledger-gated notification for both participants.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.exchange_review_notify_reveal_pair(p_room_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_participant uuid;
    v_counterpart uuid;
    v_name text;
    v_sent integer := 0;
BEGIN
    FOR v_participant, v_counterpart IN
        SELECT r.sharer, r.requester
        FROM public.rooms r
        WHERE r.id = p_room_id
        UNION ALL
        SELECT r.requester, r.sharer
        FROM public.rooms r
        WHERE r.id = p_room_id
    LOOP
        -- The ledger row IS the "already notified?" gate: unique PK, so
        -- concurrent flippers serialise and only the winner sends.
        INSERT INTO public.exchange_review_notifications (room_id, recipient_id)
        VALUES (p_room_id, v_participant)
        ON CONFLICT DO NOTHING;
        IF FOUND THEN
            SELECT COALESCE(p.nickname, 'your exchange partner')
            INTO v_name
            FROM public.profiles p
            WHERE p.id = v_counterpart;

            INSERT INTO public.user_notifications (
                recipient_id, actor_id, type, title, body, room_id, data
            ) VALUES (
                v_participant,
                v_counterpart,
                'review_received',
                'Your exchange review with ' || v_name || ' is revealed',
                'Reviews are now visible to both sides of your exchange.',
                p_room_id,
                jsonb_build_object(
                    'exchange_review_reveal', true,
                    'room_id', p_room_id,
                    'counterpart_id', v_counterpart
                )
            );
            v_sent := v_sent + 1;
        END IF;
    END LOOP;
    RETURN v_sent;
END;
$$;

COMMENT ON FUNCTION public.exchange_review_notify_reveal_pair(uuid) IS 'Notifies both participants of a revealed exchange room, once per room per user, via the exchange_review_notifications ledger (PK = dedupe gate). Called by the mutuality trigger and the daily reveal sweep; never by clients (EXECUTE revoked).';

-- ---------------------------------------------------------------------------
-- 3. Trigger point 1 — mutuality flip.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.exchange_reviews_notify_reveal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
    -- Single source: the reveal predicate. The count arm is the card's
    -- "this insert made it true" condition — the counterpart row existed.
    IF NOT public.exchange_review_is_revealed(NEW.room_id) THEN
        RETURN NEW;
    END IF;
    IF (SELECT count(*) FROM public.exchange_reviews WHERE room_id = NEW.room_id) < 2 THEN
        RETURN NEW;
    END IF;

    PERFORM public.exchange_review_notify_reveal_pair(NEW.room_id);
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.exchange_reviews_notify_reveal() IS 'AFTER INSERT trigger on exchange_reviews: when this insert flips the room revealed by mutuality (both rows present), notify both participants once through the ledger-gated pair notifier.';

CREATE TRIGGER exchange_reviews_reveal_notify
    AFTER INSERT ON public.exchange_reviews
    FOR EACH ROW EXECUTE FUNCTION public.exchange_reviews_notify_reveal();

-- ---------------------------------------------------------------------------
-- 4. Trigger point 2 — daily window-expiry sweep (Rule 16: pg_cron-direct,
--    pure SQL, no edge-function fan-out).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.exchange_reviews_reveal_sweep()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_room uuid;
    v_candidates integer := 0;
    v_sent integer := 0;
BEGIN
    FOR v_room IN
        SELECT er.room_id
        FROM public.exchange_reviews er
        GROUP BY er.room_id
        HAVING min(er.created_at) <= now() - interval '72 hours'
           AND public.exchange_review_is_revealed(er.room_id)
           AND NOT EXISTS (
               SELECT 1
               FROM public.exchange_review_notifications n
               WHERE n.room_id = er.room_id
           )
        ORDER BY min(er.created_at)
    LOOP
        v_candidates := v_candidates + 1;
        v_sent := v_sent + public.exchange_review_notify_reveal_pair(v_room);
    END LOOP;

    RETURN jsonb_build_object(
        'candidates', v_candidates,
        'notifications_sent', v_sent
    );
END;
$$;

COMMENT ON FUNCTION public.exchange_reviews_reveal_sweep() IS 'Daily 0 6 * * * pg_cron sweep: for rooms whose first exchange review is >72h old, still revealed per exchange_review_is_revealed(), and not yet in the exchange_review_notifications ledger, notify both participants once. Returns {candidates, notifications_sent} for cron.job_run_details.';

-- Idempotent schedule (20261215080000 idiom): unschedule any existing job
-- with this name, then schedule. A bare SELECT cron.schedule(...) fails on
-- replay over its own result.
DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'exchange-review-reveal-sweep'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'exchange-review-reveal-sweep',
            '0 6 * * *',
            $cron$SELECT public.exchange_reviews_reveal_sweep();$cron$
        );
    END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Grants: the trigger function, pair helper and sweep are internal —
--    EXECUTE revoked from PUBLIC/anon/authenticated (the sweep runs as the
--    scheduling superuser; service_role keeps EXECUTE via the schema-wide
--    grant for the service-key RPC probe).
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.exchange_review_notify_reveal_pair(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_reviews_notify_reveal() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_reviews_reveal_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.exchange_reviews_reveal_sweep() TO postgres, service_role;