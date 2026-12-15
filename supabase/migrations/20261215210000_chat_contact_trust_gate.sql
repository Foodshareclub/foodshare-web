-- t_7c47c041: Mask contact details in chat until mutual trust threshold (T&S).
--
-- Sibling class of the listing text gate (20261215160000, t_29e443c5):
-- listings already reject contact_info_email/contact_info_phone at the posts
-- write choke point; this pins the messaging side of the same off-platform
-- leakage class. Phone/email typed into a chat message is an off-platform
-- dealing route; the card's mechanism is a MUTUAL trust bar — contact
-- details are only allowed once BOTH room participants clear it.
--
-- Trust state source: forum_user_stats.trust_level — the live ladder
-- (0 New User .. 4 Leader). Threshold 2 ("Member") is the first rung whose
-- can_send_messages = true, so the bar reuses the platform's own trust
-- semantics instead of inventing a parallel scale. NOTE:
-- get_user_trust_level()/forum_trust_progress are NOT the source —
-- forum_trust_progress does not exist in prod (verified 2026-12-15), so
-- get_user_trust_level() cannot run; this gate reads the ladder directly.
-- A profile with no forum_user_stats row is level 0 (bar not met) — the
-- conservative default: an account that has earned no trust cannot unmask
-- contact details. Silenced users are demoted to 0 by
-- calculate_trust_level(), so the bar re-tightens on text edits while the
-- sender is silenced.
--
-- Mechanism (one choke point for EVERY writer — web RLS, app direct
-- writes, RPCs, service role): BEFORE INSERT OR UPDATE OF text trigger on
-- room_participants, RAISE check_violation (23514) with user-facing
-- guidance (triggers fire regardless of role, unlike RLS policies).
-- UPDATE OF scoping: non-text edits do not fire. An unresolvable room
-- (NULL/missing room_id) fails closed: contact details in an orphan
-- message are exactly the leakage shape.
--
-- Classifier: the same two regexes as listing_text_violation, carrying its
-- precision notes (phone = 3-3-4 separated structure or a bare 10-15 digit
-- run — quantities, prices with separators, times and street numbers do
-- not match; email = the conventional shape). external_url is deliberately
-- NOT a chat class here — the card's scope is phone/email; chat URL
-- handling is a separate product decision.
--
-- rooms.email_to: dead column — 0/13 rows filled and no writer anywhere in
-- the migration corpus (verified 2026-12-15). Stripped from the web client
-- select in the same wave; dropping the column is a dead-object-wave
-- action (Playbook records it). forum_messages (legacy DM table) holds 0
-- rows and is not gated.

CREATE OR REPLACE FUNCTION public.chat_contact_trust_met(p_user_a uuid, p_user_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
    -- COALESCE OUTSIDE the subselect: a missing stats row makes the
    -- subquery NULL (not 0), and NULL >= 2 propagates through NOT in the
    -- trigger, which would let contact details pass for a profile with no
    -- forum_user_stats row. Boundary-tested (l2_norow) on scratch PG17.
    SELECT COALESCE((SELECT trust_level FROM forum_user_stats WHERE profile_id = p_user_a), 0) >= 2
       AND COALESCE((SELECT trust_level FROM forum_user_stats WHERE profile_id = p_user_b), 0) >= 2;
$function$;

CREATE OR REPLACE FUNCTION public.chat_contact_violation(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
    SELECT CASE
        WHEN c ~* '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' THEN 'contact_info_email'
        WHEN c ~ '(\+?[0-9]{1,3}[ .-]?)?\(?[0-9]{3}\)?[ .-][0-9]{3}[ .-][0-9]{4}' THEN 'contact_info_phone'
        WHEN c ~ '\+[0-9]{10,15}' THEN 'contact_info_phone'
        ELSE NULL
    END
    FROM (SELECT coalesce(p_text, '') AS c) s;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_chat_contact_gate()
RETURNS trigger
LANGUAGE plpgsql
-- Trigger bodies run as the invoking role; SECURITY INVOKER keeps the gate
-- honest for RPC writes (same rationale as enforce_listing_text_gate).
SET search_path TO ''
AS $function$
DECLARE
    v_class text;
    v_sharer uuid;
    v_requester uuid;
BEGIN
    v_class := public.chat_contact_violation(NEW.text);
    IF v_class IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT r.sharer, r.requester INTO v_sharer, v_requester
    FROM public.rooms r
    WHERE r.id = NEW.room_id;

    -- Fail closed: an unresolvable room cannot establish a mutual bar.
    IF v_sharer IS NULL OR v_requester IS NULL
       OR NOT public.chat_contact_trust_met(v_sharer, v_requester) THEN
        RAISE EXCEPTION 'Chat contact details unlock once both of you reach Member trust level — keep coordination inside the app.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

-- Production may already carry this trigger from an out-of-band application
-- (the listing-gate wave's shape), so drop first — safe on both states.
DROP TRIGGER IF EXISTS chat_contact_gate ON public.room_participants;

CREATE TRIGGER chat_contact_gate
    BEFORE INSERT OR UPDATE OF text
    ON public.room_participants
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_chat_contact_gate();