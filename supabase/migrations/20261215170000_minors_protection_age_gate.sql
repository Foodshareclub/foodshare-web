-- t_32532cdb: Minors protection — age gate plus COPPA/UK-OSA stricter handling.
--
-- The estate's served policy already claims protection (privacy text: "not
-- intended for children under 13"; Community Guidelines §4: "no adult contacts
-- minors through the platform"), but nothing in code carried an age: signup
-- collects no date of birth, profiles.birth_date is a NOT NULL placeholder
-- ('1990-01-01', no CHECK), and every contact surface (food-chat rooms, forum
-- DMs, volunteer role assignment) accepts any pair. This migration makes age a
-- first-class, server-enforced fact and separates the contact paths by age band:
--
--   1. profiles.birth_date gets a plausibility CHECK (1900..today).
--   2. Three single-source helpers (house pattern, cf. is_account_old_enough):
--        is_minor(p_profile_id)                 -- birth_date => under 18
--        profiles_contact_compatible(a, b)      -- both exist AND same band
--        conversation_accepts_participant(c, p) -- band-consistent join
--      SECURITY DEFINER, pinned search_path, EXECUTE revoked from PUBLIC/anon
--      (a contact-compatibility oracle must not be an anon info leak).
--   3. RESTRICTIVE RLS (AND-ed with the existing permissive policies, drops
--      nothing) on the three client-facing contact writes: rooms INSERT
--      (1:1 food chat), forum_conversation_participants INSERT (DM joins),
--      user_roles INSERT (volunteer is 18+ — in-person food-handling role).
--   4. start_conversation (SECURITY DEFINER DM creation, bypasses RLS) gates
--      itself: a conversation must stay within one age band.
--   5. handle_new_user maps signup metadata date_of_birth -> profiles.birth_date
--      (validated + range-checked), rejects under-13 at the DB floor (COPPA-
--      aligned with the served claim; any client that sends a DOB is held to
--      it), and applies the stricter under-18 defaults at profile creation:
--      location_sharing_enabled = false, profile_visibility = 'private'
--      (preferred_contact_method already defaults to 'in_app').
--
-- Known residual (documented in docs/MINORS_PROTECTION_2026-12-15.md):
-- accounts created before this migration carry the placeholder birth_date and
-- read as adults; OAuth/Apple signups send no DOB. Both are onboarding-flow
-- gaps, follow-up cards, not bypasses of anything enforced here.

BEGIN;

-- ── 1. birth_date plausibility ──────────────────────────────────────────────
-- Pre-existing rows carry '1990-01-01' and satisfy the constraint; any future
-- garbage (future dates, pre-1900) is refused at the column boundary.
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_birth_date_sanity
  CHECK (birth_date >= DATE '1900-01-01' AND birth_date <= CURRENT_DATE);

-- ── 2. Single-source age helpers ────────────────────────────────────────────

-- TRUE only for an existing profile whose birth_date is under 18. A missing
-- profile reads FALSE here; profiles_contact_compatible fails closed for that
-- case instead, so no gate trusts this function alone.
CREATE OR REPLACE FUNCTION public.is_minor(p_profile_id uuid)
RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = p_profile_id
          AND birth_date > (CURRENT_DATE - make_interval(years => 18))::date
    );
$$;

COMMENT ON FUNCTION public.is_minor(uuid) IS
  'Minors gate (t_32532cdb): TRUE when the profile exists and is under 18 by birth_date. Single source of the 18-year boundary.';

-- Both profiles must exist and sit in the same age band (both adults or both
-- minors). Missing profile => FALSE (fail closed): an unverifiable counterpart
-- is not a contactable counterpart.
CREATE OR REPLACE FUNCTION public.profiles_contact_compatible(p_a uuid, p_b uuid)
RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT
      a.id IS NOT NULL
      AND b.id IS NOT NULL
      AND public.is_minor(a.id) = public.is_minor(b.id)
    FROM public.profiles a
    CROSS JOIN public.profiles b
    WHERE a.id = p_a AND b.id = p_b;
$$;

COMMENT ON FUNCTION public.profiles_contact_compatible(uuid, uuid) IS
  'Minors gate (t_32532cdb): TRUE only when both profiles exist and are in the same age band. Fail-closed on missing profiles.';

-- Band-consistent join check for an existing conversation: TRUE when the
-- conversation has no participants yet, otherwise TRUE only when every
-- participant is contact-compatible with the joining profile.
-- (left_at was dropped as a dead column by 20261108260000 — participation is
-- row-deletion now, so every row counts as a participant.)
CREATE OR REPLACE FUNCTION public.conversation_accepts_participant(
    p_conversation_id uuid,
    p_profile_id uuid
) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT NOT EXISTS (
        SELECT 1
        FROM public.forum_conversation_participants cp
        WHERE cp.conversation_id = p_conversation_id
          AND NOT public.profiles_contact_compatible(cp.profile_id, p_profile_id)
    );
$$;

COMMENT ON FUNCTION public.conversation_accepts_participant(uuid, uuid) IS
  'Minors gate (t_32532cdb): TRUE when a conversation has no participants, or all are in the joining profile''s age band.';

-- A compatibility oracle is not anon-visible: revoke the default PUBLIC grant,
-- then grant only the roles that legitimately ask (authenticated clients via
-- caller JWT, edge functions via service role). The RESTRICTIVE policies run as
-- the invoking role and need the grant too.
REVOKE EXECUTE ON FUNCTION public.is_minor(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.profiles_contact_compatible(uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.conversation_accepts_participant(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_minor(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.profiles_contact_compatible(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.conversation_accepts_participant(uuid, uuid) TO authenticated, service_role;

-- ── 3. RESTRICTIVE contact gates (defense in depth at the table boundary) ──
-- Permissive policies OR together, so gating requires RESTRICTIVE (AND-ed).
-- Each drops nothing that was previously legal within one age band.

CREATE POLICY "Minors gate: rooms are age-band separated"
    ON public.rooms
    AS RESTRICTIVE
    FOR INSERT
    TO authenticated
    WITH CHECK (public.profiles_contact_compatible(sharer, requester));

CREATE POLICY "Minors gate: conversation joins stay in-band"
    ON public.forum_conversation_participants
    AS RESTRICTIVE
    FOR INSERT
    TO authenticated
    WITH CHECK (public.conversation_accepts_participant(conversation_id, profile_id));

-- Volunteer is an in-person, food-handling, meet-strangers role: 18+ only.
-- (Assignment itself is service-role/admin-managed; this is the belt.)
CREATE POLICY "Minors gate: volunteer role is 18+"
    ON public.user_roles
    AS RESTRICTIVE
    FOR INSERT
    TO authenticated
    WITH CHECK (
        NOT EXISTS (
            SELECT 1 FROM public.roles r
            WHERE r.id = user_roles.role_id AND r.name = 'volunteer'
        )
        OR NOT public.is_minor(user_roles.profile_id)
    );

-- ── 4. start_conversation: gate inside the DEFINER function ────────────────
-- The RPC bypasses RLS, so the band rule lives in the function body: the
-- creator and every requested participant must be in one age band. Gated
-- BEFORE the existing-conversation lookup so even reuse of a mixed pair is
-- refused. Pre-migration data cannot contain mixed pairs (every legacy account
-- reads adult under the placeholder birth_date), so nothing existing breaks.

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

-- ── 5. handle_new_user: DOB capture, 13-floor, stricter minors defaults ────
-- Preserves the 20260623000000 mapping behavior (names/avatar/location + the
-- UPDATE trigger's COALESCE semantics) and adds:
--   * date_of_birth metadata -> validated birth_date (parse + 1900..today);
--   * under-13 => hard reject (DB floor; COPPA-aligned with the served claim);
--   * under-18 => location_sharing_enabled = false, profile_visibility =
--     'private' at creation (stricter defaults; preferred_contact_method is
--     already 'in_app' by column default).
-- The ON CONFLICT path never overwrites an existing birth_date with the
-- placeholder and never re-applies creation defaults.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  signup_lat double precision;
  signup_lon double precision;
  user_location extensions.geography;
  meta_first_name text;
  meta_last_name text;
  meta_name text;
  meta_avatar text;
  meta_dob text;
  v_birth_date date := NULL;
  v_is_minor boolean := false;
BEGIN
  -- Extract signup location from user_metadata if available
  signup_lat := (new.raw_user_meta_data->'signup_location'->>'latitude')::double precision;
  signup_lon := (new.raw_user_meta_data->'signup_location'->>'longitude')::double precision;

  -- Extract name fields
  meta_first_name := new.raw_user_meta_data->>'first_name';
  meta_last_name := new.raw_user_meta_data->>'last_name';
  meta_name := new.raw_user_meta_data->>'name';
  meta_avatar := new.raw_user_meta_data->>'avatar_url';

  -- Fallback logic for full name
  IF meta_first_name IS NULL AND meta_name IS NOT NULL THEN
    IF position(' ' in meta_name) > 0 THEN
      meta_first_name := split_part(meta_name, ' ', 1);
      meta_last_name := right(meta_name, length(meta_name) - length(meta_first_name) - 1);
    ELSE
      meta_first_name := meta_name;
      meta_last_name := NULL;
    END IF;
  END IF;

  -- Minors protection (t_32532cdb): map and validate signup date of birth.
  meta_dob := new.raw_user_meta_data->>'date_of_birth';
  IF meta_dob IS NOT NULL AND meta_dob <> '' THEN
    BEGIN
      v_birth_date := meta_dob::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_DATE_OF_BIRTH: signup date_of_birth is not a valid date';
    END;
    IF v_birth_date < DATE '1900-01-01' OR v_birth_date > CURRENT_DATE THEN
      RAISE EXCEPTION 'DATE_OF_BIRTH_OUT_OF_RANGE: signup date_of_birth is outside the plausible range';
    END IF;
    -- COPPA-aligned floor: the served privacy text says the service is not
    -- intended for children under 13; hold every DOB-carrying client to it.
    IF v_birth_date > (CURRENT_DATE - make_interval(years => 13))::date THEN
      RAISE EXCEPTION 'MINIMUM_AGE_REQUIRED: FoodShare requires users to be at least 13';
    END IF;
    v_is_minor := v_birth_date > (CURRENT_DATE - make_interval(years => 18))::date;
  END IF;

  -- Create PostGIS point if coordinates are valid
  IF signup_lat IS NOT NULL AND signup_lon IS NOT NULL
     AND signup_lat >= -90 AND signup_lat <= 90
     AND signup_lon >= -180 AND signup_lon <= 180 THEN
    user_location := extensions.ST_SetSRID(extensions.ST_MakePoint(signup_lon, signup_lat), 4326)::extensions.geography;
  ELSE
    user_location := NULL;
  END IF;

  -- Insert profile with location and metadata
  INSERT INTO public.profiles (
    id, email, location, first_name, second_name, nickname, avatar_url, is_active, is_verified, created_time,
    birth_date, location_sharing_enabled, profile_visibility
  )
  VALUES (
    new.id,
    new.email,
    user_location,
    COALESCE(meta_first_name, ''),
    COALESCE(meta_last_name, ''),
    COALESCE(meta_name, new.raw_user_meta_data->>'full_name', ''),
    COALESCE(
      meta_avatar,
      'https://api.foodshare.club/storage/v1/object/public/profiles/avatar.png'
    ),
    true,
    false,
    NOW(),
    COALESCE(v_birth_date, DATE '1990-01-01'),
    NOT v_is_minor,
    CASE WHEN v_is_minor THEN 'private' ELSE 'public' END
  )
  ON CONFLICT (id) DO UPDATE SET
    location = COALESCE(profiles.location, EXCLUDED.location),
    first_name = COALESCE(profiles.first_name, EXCLUDED.first_name),
    second_name = COALESCE(profiles.second_name, EXCLUDED.second_name),
    nickname = COALESCE(profiles.nickname, EXCLUDED.nickname),
    avatar_url = COALESCE(profiles.avatar_url, EXCLUDED.avatar_url),
    birth_date = COALESCE(v_birth_date, profiles.birth_date);

  RETURN new;
END;
$$;

COMMENT ON FUNCTION public.handle_new_user() IS 'Creates or updates a profile when a user signs up or updates their metadata. Maps user_metadata natively (names, location, date_of_birth). Validates the DOB, enforces the 13+ floor, and applies stricter privacy defaults for under-18 profiles at creation.';

COMMIT;
