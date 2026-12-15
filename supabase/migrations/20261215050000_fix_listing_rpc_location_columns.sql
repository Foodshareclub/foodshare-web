-- Hotfix: listing create/update RPCs referenced posts.latitude / posts.longitude,
-- columns that do not exist on posts. posts carries location as
-- extensions.geography(Point,4326) with location_json GENERATED from it, so every
-- create_listing_transactional call died with: column "latitude" of relation "posts"
-- does not exist (prod posting outage). update_listing_transactional had the same dead
-- column refs in its return payload (edit path broken too).
-- Fix: build location from the validated lat/lon via
-- ST_SetSRID(ST_MakePoint(lng,lat),4326) and reconstruct latitude/longitude in the
-- return via ST_Y/ST_X(location::geometry) -- matching the baseline convention.
-- Verified in prod with a rolled-back create->update lifecycle test (success=true).

CREATE OR REPLACE FUNCTION public.create_listing_transactional(p_profile_id uuid, p_title text, p_description text DEFAULT NULL::text, p_post_type text DEFAULT 'food'::text, p_images text[] DEFAULT NULL::text[], p_latitude double precision DEFAULT NULL::double precision, p_longitude double precision DEFAULT NULL::double precision, p_pickup_address text DEFAULT NULL::text, p_pickup_time text DEFAULT NULL::text, p_category_id integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

    INSERT INTO public.posts (profile_id, post_name, post_description, post_type, images, location, post_address, pickup_time, category_id, is_active, is_arranged, post_views, post_like_counter)
    VALUES (p_profile_id, v_sanitized->>'title', NULLIF(v_sanitized->>'description', ''), v_sanitized->>'postType', p_images, extensions.ST_SetSRID(extensions.ST_MakePoint((v_sanitized->>'longitude')::double precision, (v_sanitized->>'latitude')::double precision), 4326)::extensions.geography, NULLIF(v_sanitized->>'pickupAddress', ''), NULLIF(v_sanitized->>'pickupTime', ''), p_category_id, true, false, 0, 0)
    RETURNING id INTO v_post_id;

    INSERT INTO public.post_activity_logs (post_id, actor_id, activity_type, metadata)
    VALUES (v_post_id, p_profile_id, 'created', jsonb_build_object('post_type', v_sanitized->>'postType', 'has_images', array_length(p_images, 1) > 0));

    SELECT jsonb_build_object('success', true, 'error', NULL, 'listing', jsonb_build_object('id', p.id, 'profileId', p.profile_id, 'postName', p.post_name, 'postDescription', p.post_description, 'postType', p.post_type, 'images', p.images, 'latitude', extensions.ST_Y(p.location::extensions.geometry), 'longitude', extensions.ST_X(p.location::extensions.geometry), 'postAddress', p.post_address, 'pickupTime', p.pickup_time, 'categoryId', p.category_id, 'isActive', p.is_active, 'isArranged', p.is_arranged, 'postViews', p.post_views, 'postLikeCounter', p.post_like_counter, 'createdAt', p.created_at))
    INTO v_result FROM public.posts p WHERE p.id = v_post_id;

    RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_listing_transactional(p_listing_id integer, p_title text DEFAULT NULL::text, p_description text DEFAULT NULL::text, p_is_active boolean DEFAULT NULL::boolean, p_pickup_address text DEFAULT NULL::text, p_pickup_time text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_validation JSONB;
    v_existing RECORD;
    v_result JSONB;
BEGIN
    SELECT * INTO v_existing FROM public.posts WHERE id = p_listing_id;

    IF v_existing IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'RESOURCE_NOT_FOUND', 'message', 'Listing not found'), 'listing', NULL);
    END IF;

    IF v_existing.profile_id != auth.uid() THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'AUTH_FORBIDDEN', 'message', 'You can only update your own listings'), 'listing', NULL);
    END IF;

    v_validation := public.validate_listing_update(p_listing_id, p_title, p_description, p_is_active, NULL);

    IF NOT (v_validation->>'valid')::BOOLEAN THEN
        RETURN jsonb_build_object('success', false, 'error', jsonb_build_object('code', 'VALIDATION_ERROR', 'message', 'Update validation failed', 'details', v_validation->'errors'), 'listing', NULL);
    END IF;

    UPDATE public.posts SET
        post_name = COALESCE(NULLIF(TRIM(p_title), ''), post_name),
        post_description = CASE WHEN p_description IS NOT NULL THEN NULLIF(TRIM(p_description), '') ELSE post_description END,
        is_active = COALESCE(p_is_active, is_active),
        post_address = CASE WHEN p_pickup_address IS NOT NULL THEN NULLIF(TRIM(p_pickup_address), '') ELSE post_address END,
        pickup_time = CASE WHEN p_pickup_time IS NOT NULL THEN NULLIF(TRIM(p_pickup_time), '') ELSE pickup_time END,
        updated_at = now()
    WHERE id = p_listing_id;

    INSERT INTO public.post_activity_logs (post_id, actor_id, activity_type, metadata)
    VALUES (p_listing_id, auth.uid(), 'updated', jsonb_build_object('fields_updated', jsonb_strip_nulls(jsonb_build_object('title', p_title, 'description', p_description, 'is_active', p_is_active))));

    SELECT jsonb_build_object('success', true, 'error', NULL, 'listing', jsonb_build_object('id', p.id, 'profileId', p.profile_id, 'postName', p.post_name, 'postDescription', p.post_description, 'postType', p.post_type, 'images', p.images, 'latitude', extensions.ST_Y(p.location::extensions.geometry), 'longitude', extensions.ST_X(p.location::extensions.geometry), 'postAddress', p.post_address, 'pickupTime', p.pickup_time, 'isActive', p.is_active, 'isArranged', p.is_arranged, 'createdAt', p.created_at, 'updatedAt', p.updated_at))
    INTO v_result FROM public.posts p WHERE p.id = p_listing_id;

    RETURN v_result;
END;
$function$;
