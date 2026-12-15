-- t_a5866058: Trust-gating for new accounts (T&S playbook P1, gap G4).
-- New accounts earn posting rights over time: posts of every post_type
-- (food, fridge, foodbank, volunteer, ...) unlock 24h after signup, which
-- deters spam waves without taxing identity (playbook principle 1: friction
-- is earned by behavior/time, never by payment).
-- Enforcement converges on the two server-side choke points:
--   1. create_listing_transactional — the SECURITY DEFINER RPC is the only
--      client-facing posts insert path (verified: the only other
--      INSERT INTO posts in the migrations is a one-shot historical
--      backfill); the gate returns the established {success,error,listing}
--      error shape with code TRUST_GATE_NEW_ACCOUNT.
--   2. A RESTRICTIVE RLS policy on posts INSERT — defense in depth for any
--      direct table insert by the authenticated role (permissive policies
--      OR, so gating requires RESTRICTIVE or policy replacement; this is
--      additive and drops nothing).
-- Unaffected: existing accounts (all older than 24h), service-role paths,
-- reads, and every non-posts surface. Forum/messaging quotas are the P1
-- velocity variant — deferred, recorded in the playbook. Blog has no
-- enforcement surface yet (feature not in the estate) — recorded too.

CREATE OR REPLACE FUNCTION public.is_account_old_enough(
    p_profile_id uuid,
    p_min_hours integer DEFAULT 24
) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = p_profile_id
          AND created_time <= now() - make_interval(hours => p_min_hours)
    );
$$;

-- ANNOTATION (t_32e54f24, 2026-12-15): the create_listing_transactional body below
-- references posts.latitude/longitude, columns that no longer exist (posts carries
-- location geography(Point,4326) + GENERATED location_json). This body is SUPERSEDED by
-- 20261215050000_fix_listing_rpc_location_columns.sql, which runs later in replay order
-- and replaces it -- a fresh replay ends in the correct state. Do not edit this historical
-- migration in place; the annotation makes the supersession explicit.
CREATE OR REPLACE FUNCTION public.create_listing_transactional(p_profile_id uuid, p_title text, p_description text DEFAULT NULL::text, p_post_type text DEFAULT 'food'::text, p_images text[] DEFAULT NULL::text[], p_latitude double precision DEFAULT NULL::double precision, p_longitude double precision DEFAULT NULL::double precision, p_pickup_address text DEFAULT NULL::text, p_pickup_time text DEFAULT NULL::text, p_category_id integer DEFAULT NULL::integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_validation JSONB;
    v_post_id INT;
    v_result JSONB;
    v_sanitized JSONB;
BEGIN
    IF p_profile_id != auth.uid() THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', jsonb_build_object('code', 'AUTH_FORBIDDEN', 'message', 'You can only create listings for yourself'),
            'listing', NULL
        );
    END IF;

    -- Trust gate (t_a5866058, T&S playbook P1 / gap G4): posting rights are
    -- earned with account age — new accounts unlock listings 24h after signup.
    IF NOT public.is_account_old_enough(p_profile_id, 24) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', jsonb_build_object('code', 'TRUST_GATE_NEW_ACCOUNT', 'message', 'Your account is still earning posting rights — listings unlock 24 hours after signup.'),
            'listing', NULL
        );
    END IF;

    v_validation := public.validate_listing(p_title, p_description, p_images, p_post_type, p_latitude, p_longitude, p_pickup_address, p_pickup_time);

    IF NOT (v_validation->>'valid')::BOOLEAN THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', 'Listing validation failed', 'details', v_validation->'errors'),
            'listing', NULL
        );
    END IF;

    v_sanitized := v_validation->'sanitized';

    INSERT INTO public.posts (profile_id, post_name, post_description, post_type, images, latitude, longitude, post_address, pickup_time, category_id, is_active, is_arranged, post_views, post_like_counter)
    VALUES (p_profile_id, v_sanitized->>'title', NULLIF(v_sanitized->>'description', ''), v_sanitized->>'postType', p_images, (v_sanitized->>'latitude')::DOUBLE PRECISION, (v_sanitized->>'longitude')::DOUBLE PRECISION, NULLIF(v_sanitized->>'pickupAddress', ''), NULLIF(v_sanitized->>'pickupTime', ''), p_category_id, true, false, 0, 0)
    RETURNING id INTO v_post_id;

    INSERT INTO public.post_activity_logs (post_id, actor_id, activity_type, metadata)
    VALUES (v_post_id, p_profile_id, 'created', jsonb_build_object('post_type', v_sanitized->>'postType', 'has_images', array_length(p_images, 1) > 0));

    SELECT jsonb_build_object('success', true, 'error', NULL, 'listing', jsonb_build_object('id', p.id, 'profileId', p.profile_id, 'postName', p.post_name, 'postDescription', p.post_description, 'postType', p.post_type, 'images', p.images, 'latitude', p.latitude, 'longitude', p.longitude, 'postAddress', p.post_address, 'pickupTime', p.pickup_time, 'categoryId', p.category_id, 'isActive', p.is_active, 'isArranged', p.is_arranged, 'postViews', p.post_views, 'postLikeCounter', p.post_like_counter, 'createdAt', p.created_at))
    INTO v_result FROM public.posts p WHERE p.id = v_post_id;

    RETURN v_result;
END;
$$;

-- Gate 2: RESTRICTIVE policy — direct authenticated inserts into posts must
-- also clear the age gate (AND-ed with the existing permissive
-- posts_insert_policy, which stays untouched).
CREATE POLICY "trust_gate_new_accounts_posts" ON public.posts
    AS RESTRICTIVE
    FOR INSERT
    TO authenticated
    WITH CHECK (public.is_account_old_enough(profile_id, 24));
