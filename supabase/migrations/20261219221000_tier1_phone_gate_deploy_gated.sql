-- t_d934fd07: tiered identity verification — migration 2 of 2. DEPLOY-GATED.
-- Design: t_6f3c0cc0 (cybersecurity), attachment tiered-identity-verification-design.md
-- (sha256 37b31b08…ef8e97ef). Implements migration (2) of D7: the Tier 1
-- phone gate at the arrangement + chat-start chokepoints (error code
-- PHONE_VERIFICATION_REQUIRED), plus the arranged/chat_started quotas (D6)
-- that ride the same surfaces.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- DEPLOY PREREQUISITE — READ BEFORE APPLYING
--   Apply ONLY after the operator confirms the auth-instance phone provider
--   (Twilio Verify/Messaging credentials on GoTrue) is configured. Until
--   then NO account can be phone-verified (is_phone_verified reads
--   auth.users.phone_confirmed_at, which nothing writes), and this gate is
--   fail-closed by design: applying early would lock every account out of
--   arranging and chat-start. The web/app phone-collection + OTP UI is a
--   follow-up card (rides the platform provider); the deploy decision and its
--   sequencing are the operator's, recorded on t_d934fd07.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Chokepoints (live client surfaces, verified against web/app call sites):
--   * arrange_post — the arrangement RPC (iOS + Android call it; the only
--     live post_arranged_to write path — cancel_arrangement only clears the
--     columns, complete_transaction has no callers in web/app/functions).
--     Phone gate + arranged quota (20/day) on the requester.
--   * start_conversation — the DM-creation RPC (callable; the minors migration
--     already gates its body — this rebases on that definition and adds the
--     phone gate + a chat_started quota counted at NEW-conversation creation,
--     so 1:1 reuse never consumes a slot).
--   * rooms INSERT — the live web/iOS chat-start path (direct table insert
--     behind "Participants can create rooms"): a RESTRICTIVE mutual-phone
--     policy (contact gates are mutual estate-wide — minors bands, chat
--     contact trust gate) AND a BEFORE INSERT quota trigger (chat_started,
--     signup-velocity precedent: fail closed, rollback semantics, pass
--     through when there is no key to limit on). The trigger covers every
--     rooms-insert path, SECURITY DEFINER RPCs included.
--
-- Uncovered legacy surfaces (recorded, not gated): get_or_create_room (both
-- overloads) and request_item are service_role-only since 20260926000000
-- (privilege-hole revocation) — dead from the client; complete_transaction
-- (baseline:2825) has zero callers in web/app/functions and its error shape
-- predates the {success,error:{code}} contract. Revoking/deleting dead RPCs
-- is the lockdown lane's work, not this card's.
--
-- Idempotent: every statement re-applies cleanly (OR REPLACE /
-- DROP POLICY IF EXISTS / DROP TRIGGER IF EXISTS).

-- ── 0. Deploy-gate flag (D7): the migration is dark until the operator flips ─
-- The deploy pipeline auto-applies the corpus, and the Tier 1 gate is
-- fail-closed against the phone provider: until the operator confirms the
-- auth-instance phone provider (Twilio/GoTrue) is configured, NO account
-- holds phone_confirmed_at, and enforcing would lock everyone out of
-- arranging/chat. So the gate rides a feature flag, seeded FALSE (deploy is a
-- no-op); after provider config the operator flips it:
--   UPDATE public.feature_flags SET enabled = true, updated_at = now()
--    WHERE flag_key = 'tier1_phone_gate_enabled';
-- Reader follows the estate kill-switch pattern (t_e1ef9266): STABLE
-- SECURITY DEFINER, search_path='', missing row / expired / error => FALSE
-- (gate inactive — the safe direction pre-provider). Polarity is inverted
-- from the AI kill switches ON PURPOSE: this flag ENABLES enforcement.
CREATE OR REPLACE FUNCTION public.tier1_phone_gate_enabled()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT f.enabled
    FROM public.feature_flags f
    WHERE f.flag_key = 'tier1_phone_gate_enabled'
      AND (f.expires_at IS NULL OR f.expires_at > now())
  ), false);
$$;

COMMENT ON FUNCTION public.tier1_phone_gate_enabled() IS 'T&S Tier 1 deploy gate (t_d934fd07, D7): TRUE only when the operator flipped feature_flags.tier1_phone_gate_enabled after configuring the auth-instance phone provider; missing/expired/error = FALSE (gate dark).';

REVOKE ALL ON FUNCTION public.tier1_phone_gate_enabled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tier1_phone_gate_enabled() TO authenticated, service_role;

-- Seed dark. WHERE NOT EXISTS (not ON CONFLICT) — flag_key has no unique
-- constraint in the baseline DDL; this shape is idempotent on re-apply.
INSERT INTO public.feature_flags (flag_key, display_name, description, enabled)
SELECT 'tier1_phone_gate_enabled', 'Tier 1 phone gate',
       'T&S (t_d934fd07, D7): enforce platform phone verification at arrangement/chat-start. Flip to TRUE only after the auth-instance phone provider (Twilio/GoTrue) is configured — enforcing earlier would fail-closed-lock every account.',
       FALSE
WHERE NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE flag_key = 'tier1_phone_gate_enabled');

-- ── 1. arrange_post: phone gate + arranged quota ────────────────────────────
-- Body is the current definition (baseline 20260128195318:544 — the only
-- redefinition site; never redefined since) verbatim, plus the DECLARE
-- constants/verdict, the phone gate after AUTH_FORBIDDEN (auth before tier
-- gates, house order), and the quota after that (checked before the write, so
-- a gated request never consumes a slot).

CREATE OR REPLACE FUNCTION public.arrange_post(p_post_id integer, p_requester_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_post RECORD;
    v_result JSONB;
    v_verdict JSONB;
    -- D6 quota constants (provisional; lift-with-behavior is the playbook's
    -- stated direction). One named site per surface.
    c_quota_arranged_per_day CONSTANT integer := 20;
    c_quota_window_ms CONSTANT bigint := 86400000;
BEGIN
    SELECT * INTO v_post FROM public.posts WHERE id = p_post_id FOR UPDATE;

    IF v_post IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'RESOURCE_NOT_FOUND', 'message', 'Post not found'), 'post', NULL, 'notifyUserId', NULL);
    END IF;

    IF v_post.is_arranged THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'RESOURCE_CONFLICT', 'message', 'This post is already arranged'), 'post', NULL, 'notifyUserId', NULL);
    END IF;

    IF NOT v_post.is_active THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'RESOURCE_UNAVAILABLE', 'message', 'This post is no longer available'), 'post', NULL, 'notifyUserId', NULL);
    END IF;

    IF v_post.profile_id = p_requester_id THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', 'You cannot arrange your own post'), 'post', NULL, 'notifyUserId', NULL);
    END IF;

    IF p_requester_id != auth.uid() THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'AUTH_FORBIDDEN', 'message', 'You can only arrange posts for yourself'), 'post', NULL, 'notifyUserId', NULL);
    END IF;

    -- Tier 1 phone gate (t_d934fd07, D7): arranging a listing is a contact
    -- act. Fail closed on the platform phone-verified fact
    -- (auth.users.phone_confirmed_at via is_phone_verified); missing state =
    -- not verified. DEPLOY GATE: dark until the operator flips the flag
    -- (section 0) — pre-provider every account would fail closed.
    IF public.tier1_phone_gate_enabled() THEN
      IF NOT public.is_phone_verified(p_requester_id) THEN
          RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'PHONE_VERIFICATION_REQUIRED', 'message', 'Phone verification is required before arranging a listing.'), 'post', NULL, 'notifyUserId', NULL);
      END IF;

      -- Tier 1 quota (t_d934fd07, D6): 20 arrangements/day per account on the
      -- canonical limiter. Fail closed — only allowed=true passes.
      v_verdict := public.check_rate_limit('arranged:' || p_requester_id, c_quota_arranged_per_day, c_quota_window_ms);
      IF jsonb_typeof(v_verdict) IS DISTINCT FROM 'object'
        OR (v_verdict ->> 'allowed')::boolean IS DISTINCT FROM true THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'QUOTA_EXCEEDED', 'message', 'Daily limit reached for this action — please try again tomorrow.'), 'post', NULL, 'notifyUserId', NULL);
      END IF;
    END IF;

    UPDATE public.posts SET is_arranged = true, post_arranged_to = p_requester_id, post_arranged_at = now(), updated_at = now() WHERE id = p_post_id;

    INSERT INTO public.post_activity_logs (post_id, actor_id, activity_type, metadata)
    VALUES (p_post_id, p_requester_id, 'arranged', jsonb_build_object('sharer_id', v_post.profile_id, 'requester_id', p_requester_id, 'arranged_at', now()));

    SELECT jsonb_build_object('success', true, 'error', NULL, 'post', jsonb_build_object('id', p.id, 'profileId', p.profile_id, 'postName', p.post_name, 'isArranged', p.is_arranged, 'postArrangedTo', p.post_arranged_to, 'postArrangedAt', p.post_arranged_at), 'notifyUserId', v_post.profile_id)
    INTO v_result FROM public.posts p WHERE p.id = p_post_id;

    RETURN v_result;
END;
$$;

-- ── 2. start_conversation: phone gate + chat_started quota ──────────────────
-- Body is the current definition (20261215170000_minors_protection_age_gate —
-- the minors age-band gate stays exactly as landed; F5 alignment: rebase, no
-- duplication) verbatim, plus the phone gate after the minors loop and the
-- quota at NEW-conversation creation (1:1 reuse returns above without
-- consuming a slot; group chats always count).

CREATE OR REPLACE FUNCTION public.start_conversation(p_participant_ids uuid[], p_title text DEFAULT NULL::text, p_initial_message text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_conversation_id UUID;
  v_is_group BOOLEAN;
  v_participant_id UUID;
  v_existing_conversation_id UUID;
  v_creator_is_minor BOOLEAN;
  v_verdict JSONB;
  -- D6 quota constants (provisional; lift-with-behavior is the playbook's
  -- stated direction). One named site per surface.
  c_quota_chats_per_day CONSTANT integer := 20;
  c_quota_window_ms CONSTANT bigint := 86400000;
BEGIN
  v_creator_is_minor := public.is_minor(auth.uid());

  -- Minors contact gate (t_32532cdb): conversations stay within one age band.
  FOREACH v_participant_id IN ARRAY p_participant_ids
  LOOP
    IF v_participant_id != auth.uid()
       AND public.is_minor(v_participant_id) IS DISTINCT FROM v_creator_is_minor THEN
      RAISE EXCEPTION 'MINORS_CONTACT_BLOCKED: conversations are age-band separated';
    END IF;
  END LOOP;

  -- Tier 1 phone gate (t_d934fd07, D7): starting a conversation is a contact
  -- act. Fail closed on the platform phone-verified fact. DEPLOY GATE: dark
  -- until the operator flips the flag (section 0).
  IF public.tier1_phone_gate_enabled()
     AND NOT public.is_phone_verified(auth.uid()) THEN
    RAISE EXCEPTION 'PHONE_VERIFICATION_REQUIRED: phone verification is required to start conversations'
      USING ERRCODE = '23514';
  END IF;

  -- Check if it's a group chat
  v_is_group := array_length(p_participant_ids, 1) > 1;

  -- For 1:1 chats, check if conversation already exists
  -- (is_group/left_at were dropped as dead columns by 20261108260000 — the
  -- lookup is now "a conversation both profiles participate in".)
  IF NOT v_is_group THEN
    SELECT c.id INTO v_existing_conversation_id
    FROM forum_conversations c
    JOIN forum_conversation_participants cp1 ON cp1.conversation_id = c.id AND cp1.profile_id = auth.uid()
    JOIN forum_conversation_participants cp2 ON cp2.conversation_id = c.id AND cp2.profile_id = p_participant_ids[1]
    LIMIT 1;

    IF v_existing_conversation_id IS NOT NULL THEN
      RETURN v_existing_conversation_id;
    END IF;
  END IF;

  -- Tier 1 quota (t_d934fd07, D6): 20 NEW conversations/day per account on
  -- the canonical limiter. Fail closed — only allowed=true passes. Counted
  -- here, at creation, so reusing an existing 1:1 conversation never
  -- consumes a slot. DEPLOY GATE: dark until the flag flips (section 0).
  IF public.tier1_phone_gate_enabled() THEN
    v_verdict := public.check_rate_limit('chat_started:' || auth.uid(), c_quota_chats_per_day, c_quota_window_ms);
    IF jsonb_typeof(v_verdict) IS DISTINCT FROM 'object'
      OR (v_verdict ->> 'allowed')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'chat start rejected: daily limit exceeded'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Create new conversation
  INSERT INTO forum_conversations (title, created_by)
  VALUES (p_title, auth.uid())
  RETURNING id INTO v_conversation_id;

  -- Add creator as owner
  INSERT INTO forum_conversation_participants (conversation_id, profile_id, role)
  VALUES (v_conversation_id, auth.uid(), 'owner');

  -- Add other participants
  FOREACH v_participant_id IN ARRAY p_participant_ids
  LOOP
    IF v_participant_id != auth.uid() THEN
      INSERT INTO forum_conversation_participants (conversation_id, profile_id, role)
      VALUES (v_conversation_id, v_participant_id, 'member');
    END IF;
  END LOOP;

  -- Send initial message if provided
  IF p_initial_message IS NOT NULL THEN
    INSERT INTO forum_messages (conversation_id, sender_id, content)
    VALUES (v_conversation_id, auth.uid(), p_initial_message);

    UPDATE forum_conversations
    SET last_message_at = now()
    WHERE id = v_conversation_id;
  END IF;

  RETURN v_conversation_id;
END;
$$;

-- ── 3. rooms INSERT: mutual-phone RESTRICTIVE policy + quota trigger ────────
-- The live web/iOS chat-start path is a direct table insert (web
-- src/lib/data/chat.ts), so the table boundary is the RPC-less chokepoint.
-- RESTRICTIVE = AND-ed with "Participants can create rooms" and the minors
-- age-band restrictive policy; additive, drops nothing. Mutual requirement:
-- contact gates are mutual estate-wide (minors bands, chat contact trust
-- gate) — a room starts only when BOTH parties hold the platform
-- phone-verified fact. Fail closed: unverified or missing state denies.

DROP POLICY IF EXISTS "tier1_gate_rooms_need_verified_phones" ON public.rooms;
CREATE POLICY "tier1_gate_rooms_need_verified_phones" ON public.rooms
    AS RESTRICTIVE
    FOR INSERT
    TO authenticated
    WITH CHECK (
        -- DEPLOY GATE (D7): dark until the operator flips the flag —
        -- pre-provider every pair would fail closed.
        NOT public.tier1_phone_gate_enabled()
        OR (public.is_phone_verified(sharer) AND public.is_phone_verified(requester))
    );

-- The chat_started quota at the table boundary: signup-velocity precedent —
-- fail closed (only allowed=true passes; a raised INSERT rolls back with the
-- statement, so rejections never consume a slot), pass through when there is
-- no key to limit on (service_role/admin lane — the RESTRICTIVE policy above
-- still gates authenticated direct inserts), named constants in one site.
CREATE OR REPLACE FUNCTION public.enforce_room_chat_quota()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_verdict jsonb;
  c_quota_chats_per_day CONSTANT integer := 20;
  c_quota_window_ms CONSTANT bigint := 86400000;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NEW;
  END IF;

  -- DEPLOY GATE (D7): dark until the operator flips the flag (section 0).
  IF public.tier1_phone_gate_enabled() THEN
    v_verdict := public.check_rate_limit('chat_started:' || v_uid, c_quota_chats_per_day, c_quota_window_ms);
    IF jsonb_typeof(v_verdict) IS DISTINCT FROM 'object'
      OR (v_verdict ->> 'allowed')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'chat start rejected: daily limit exceeded'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.enforce_room_chat_quota() IS 'T&S Tier 1 (t_d934fd07, D6): 20 chat starts/day per account at the rooms boundary (BEFORE INSERT). Fail closed; pass-through when auth.uid() is NULL (service_role/admin lane). Message contract mirrors the signup-velocity trigger.';

-- Trigger functions are not callable through PostgREST (trigger signature),
-- but revoke the default PUBLIC grant anyway — the estate's function-hygiene
-- pattern (20261101002000). Trigger firing does not check EXECUTE.
REVOKE ALL ON FUNCTION public.enforce_room_chat_quota() FROM PUBLIC;

DROP TRIGGER IF EXISTS enforce_room_chat_quota ON public.rooms;
CREATE TRIGGER enforce_room_chat_quota
  BEFORE INSERT ON public.rooms
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_room_chat_quota();