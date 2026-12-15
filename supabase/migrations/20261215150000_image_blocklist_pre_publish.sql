-- Pre-publish image blocklist filter (t_f96d93bf, T&S playbook: automated
-- pre-publish abuse filter).
--
-- Mechanism:
--   * capture — api-v1-images records the 64-bit dHash (16 hex chars, same
--     params as the AI stock-dedup pipeline) of every stored listing image in
--     listing_image_hashes, keyed by public URL. Best-effort: capture failure
--     logs and continues; a missing row means "gate cannot match", never
--     "allowed by policy".
--   * gate — images_hit_blocklist() is the single source of truth for the
--     match (threshold 5/64 bits, mirroring STOCK_HAMMING_THRESHOLD in
--     api-v1-ai image-pipeline: same image after re-encode/crop matches,
--     distinct food photos sit far above it). It is enforced at BOTH write
--     layers:
--       1. posts_image_blocklist_trg — BEFORE INSERT OR UPDATE OF images on
--          posts. Triggers fire for every role, so this covers the RPC insert,
--          the api-v1-products service-role insert/update, and the web's
--          RLS-bound direct .from("posts").update() alike. The UPDATE branch
--          skips no-op value changes (the web edit path spreads images on every
--          save) so an already-published blocked image cannot make unrelated
--          edits fail; removal/takedown stays possible.
--       2. create_listing_transactional — the RPC returns the established
--          {success, error:{code,message}} shape with IMAGE_BLOCKLIST_MATCH
--          instead of a trigger exception. update_listing_transactional takes
--          no images parameter, so it needs no gate.
--   * blocklist — blocked_image_hashes is seeded by card t_cbc1e0d8 (hashes of
--     removed violating content + appeal path). This migration ships the
--     mechanism with an empty list; RLS enabled + no policies = default-deny
--     for client roles (same expression as the estate's service-role-only
--     tables).
--
-- Verified: phash_hamming boundaries (0/1/64 bits exact) on a scratch PG17;
-- full gate boundaries in supabase/tests/image_blocklist_contract.sql.

-- =============================================================================
-- Tables
-- =============================================================================

CREATE TABLE public.listing_image_hashes (
    image_url text PRIMARY KEY,
    phash char(16) NOT NULL CHECK (phash ~ '^[0-9a-f]{16}$'),
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.listing_image_hashes ENABLE ROW LEVEL SECURITY;

-- Upload capture writes through the caller's own RLS client; scope inserts to
-- URLs under the caller's storage prefix ({userId}/ is enforced by
-- scopedUploadPath). Polluting the mapping with foreign URLs is impossible;
-- polluting it with own URLs is harmless (own content only).
CREATE POLICY listing_image_hashes_insert_own ON public.listing_image_hashes
    FOR INSERT TO authenticated
    WITH CHECK (image_url LIKE '%/' || auth.uid()::text || '/%');

CREATE TABLE public.blocked_image_hashes (
    phash char(16) PRIMARY KEY CHECK (phash ~ '^[0-9a-f]{16}$'),
    reason text,
    source text,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.blocked_image_hashes ENABLE ROW LEVEL SECURITY;
-- No policies by design: writes are service-role (BYPASSRLS) only — seeding
-- from removed violating content is card t_cbc1e0d8. Reads happen inside the
-- SECURITY DEFINER gate below. Default-privilege grants revoked so no client
-- role holds a write grant on a policy-less table (rls-audit invariant).
REVOKE ALL ON TABLE public.blocked_image_hashes FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- Hamming distance over 16-hex dHashes
-- =============================================================================
-- ('x' || hex)::bit(64) is a bit-string literal cast; # is bitwise XOR;
-- bit_count counts set bits. Verified exact at 0/1/64 on PG17.

CREATE OR REPLACE FUNCTION public.phash_hamming(a text, b text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $$
    SELECT bit_count((('x' || a)::bit(64)) # (('x' || b)::bit(64)));
$$;

-- =============================================================================
-- Gate (single source of truth for the match)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.images_hit_blocklist(p_image_urls text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM unnest(COALESCE(p_image_urls, '{}'::text[])) AS u(url)
        JOIN public.listing_image_hashes h ON h.image_url = u.url
        JOIN public.blocked_image_hashes b
          ON public.phash_hamming(h.phash, b.phash) <= 5
    );
$$;

-- =============================================================================
-- Trigger backstop — covers every write path, every role
-- =============================================================================

CREATE OR REPLACE FUNCTION public.enforce_image_blocklist()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
    -- UPDATE OF images fires even when the value is unchanged (full-row
    -- spreads from the web edit path); skip the no-op so unrelated edits to an
    -- already-published listing never fail on content they did not change.
    IF TG_OP = 'UPDATE' AND NEW.images IS NOT DISTINCT FROM OLD.images THEN
        RETURN NEW;
    END IF;

    IF public.images_hit_blocklist(NEW.images) THEN
        RAISE EXCEPTION 'One or more images match content that was removed for violating our community guidelines.'
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER posts_image_blocklist_trg
    BEFORE INSERT OR UPDATE OF images ON public.posts
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_image_blocklist();

-- =============================================================================
-- RPC gate — clean error shape on the client-facing listing RPC.
-- Body copied verbatim from 20261215050000 (current definer) with the gate
-- inserted after the trust gate, before validate_listing.
-- =============================================================================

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

    -- Image blocklist gate (t_f96d93bf): perceptual-hash match against the
    -- known-bad set before publish. The posts trigger is the backstop for
    -- every other write path; this returns the established error shape.
    IF public.images_hit_blocklist(p_images) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', jsonb_build_object('code', 'IMAGE_BLOCKLIST_MATCH', 'message', 'One or more images in this listing match content that was removed for violating our community guidelines.'),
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