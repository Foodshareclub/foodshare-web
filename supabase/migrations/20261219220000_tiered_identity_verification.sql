-- t_d934fd07: tiered identity verification — migration 1 of 2.
-- Design: t_6f3c0cc0 (cybersecurity), attachment tiered-identity-verification-design.md
-- (sha256 37b31b08…ef8e97ef). Decisions D1–D7 are baked in; this migration
-- implements migration (1) of D7 — everything with no external dependency:
--
--   * identity_verifications — RESULT-ONLY registry (D5): the verification
--     outcome, never the document. Admin-only RLS, service-role-only writes
--     (appeals shape), soft revoke (trusted_flaggers shape). NO document-image
--     or document-number columns anywhere, ever — enforcement needs the
--     boolean; a document hoard is a breach target with zero enforcement value
--     (GDPR Art. 5(1)(c)/(e), Art. 25 minimization).
--   * is_phone_verified(p_profile_id) — the single source of the phone-verified
--     fact (D3): reads the platform state (auth.users.phone_confirmed_at via
--     the 1:1 profile↔user id), SECURITY DEFINER, search_path pinned, EXECUTE
--     revoked from PUBLIC/anon (house pattern cf. is_minor /
--     is_account_old_enough). Never reads notification_settings.phone_verified
--     (stub-writable — the always-true verify_phone_for_sms wrote it),
--     profiles.is_verified (signup flag, FALSE at creation), or mfa_sessions
--     (forgeable rows — F2).
--   * Tier 2 gate (D4/D7): post_type IN ('foodbank','fridge','organisation')
--     requires a recorded identity verification before the listing goes live,
--     enforced at BOTH house chokepoints — inside create_listing_transactional
--     (error code VERIFICATION_REQUIRED, established {success,error,listing}
--     shape) and as a RESTRICTIVE RLS policy on posts INSERT (AND-ed with the
--     existing permissive + trust-gate restrictive policies; additive).
--     Personal types stay Tier 1 (open by default — Playbook §1.1).
--   * Quotas (D6): listing_created rides the CANONICAL check_rate_limit(text,
--     int, bigint) sliding window (rate_limit_entries; canonical DDL
--     20260215120004; call precedent 20261214130000_signup_velocity_limits).
--     Fail closed: only a JSONB object with allowed=true passes. The legacy
--     overloads are NEVER called — (uuid,text,int,int) counts
--     audit.vault_access_log rows and always passes for new operations (F4),
--     (text,int,int) reads the legacy rate_limits table.
--   * DROP verify_phone_for_sms (F1): the always-true stub
--     (baseline.sql:25861, "TODO: Implement actual SMS verification") that set
--     notification_settings.phone_verified=true for any p_user_id without
--     checking the code. Dead from the client side (EXECUTE revoked to
--     service_role since 20260925000000, never-regrant list of 20261101000000)
--     but a landmine: any future regrant or service-role caller could mint a
--     false verified state. Dropped, not fixed in place — the platform phone
--     provider (D2) replaces it. The four revoked MFA functions stay revoked;
--     nothing here regrants them.
--
-- Premise corrections recorded (D1): there is NO payout surface in the estate
-- (zero grep matches across migrations+functions at design time) — "payout
-- holds" is recorded as not-applicable; the medium tier is phone confirmation
-- + quotas. No hold primitive is built.
--
-- Tier 1 (phone gate at arrangement + chat-start) is migration 2
-- (20261219221000), DEPLOY-GATED on the operator confirming the auth-instance
-- phone provider is configured — until then no account can be phone-verified
-- and a fail-closed phone gate would lock every account out.
--
-- Idempotent: every statement re-applies cleanly (IF NOT EXISTS / OR REPLACE /
-- DROP IF EXISTS / ON CONFLICT DO NOTHING).

-- ── 1. identity_verifications — RESULT-ONLY (D5) ────────────────────────────

CREATE TABLE IF NOT EXISTS public.identity_verifications (
    profile_id uuid NOT NULL,
    verification_level text NOT NULL,
    method text,
    verified_at timestamptz NOT NULL DEFAULT now(),
    verified_by uuid,
    revoked_at timestamptz,
    notes text,
    CONSTRAINT identity_verifications_pkey PRIMARY KEY (profile_id),
    CONSTRAINT identity_verifications_profile_id_fkey FOREIGN KEY (profile_id)
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT identity_verifications_verified_by_fkey FOREIGN KEY (verified_by)
        REFERENCES public.profiles(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.identity_verifications IS 'Tiered identity verification (t_d934fd07, D5): the RESULT of a verification, never the document. Admin-only RLS (is_admin()); writes are service-role-only (appeals shape, 20261214150000); revocation is soft via revoked_at (trusted_flaggers shape). No document images, numbers, or vendor artifacts — ever.';
COMMENT ON COLUMN public.identity_verifications.profile_id IS 'The verified account. PK: one result row per profile; re-verification after revocation updates the same row. CASCADEs with the account (erasure: owned row).';
COMMENT ON COLUMN public.identity_verifications.verification_level IS 'What was verified (e.g. document, organisation). Free text by design — a future vendor returns level/boolean only (D5).';
COMMENT ON COLUMN public.identity_verifications.method IS 'How it was verified (e.g. document_review, operator_sql v1).';
COMMENT ON COLUMN public.identity_verifications.verified_by IS 'The admin who recorded it, ON DELETE SET NULL (G7) — a departed admin does not erase the record.';
COMMENT ON COLUMN public.identity_verifications.revoked_at IS 'Soft-revocation timestamp. NULL = active. The Tier 2 gate reads active rows only.';

-- RLS + grants, appeals shape (20261214150000): admins read and revoke
-- through the table; there is no client-facing read and NO client INSERT —
-- the service-role lane (operator SQL, the v1 input path) is the only write
-- path. No DELETE policy: soft revocation keeps the record.
ALTER TABLE public.identity_verifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view identity verifications" ON public.identity_verifications;
CREATE POLICY "Admins can view identity verifications" ON public.identity_verifications
    FOR SELECT TO authenticated USING (public.is_admin());
DROP POLICY IF EXISTS "Admins can update identity verifications" ON public.identity_verifications;
CREATE POLICY "Admins can update identity verifications" ON public.identity_verifications
    FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Defense in depth under RLS: client roles hold no write grants except the
-- admin-gated UPDATE the revoke workflow needs. The service-role lane
-- (BYPASSRLS) is the only INSERT path.
REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.identity_verifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.identity_verifications TO authenticated;
GRANT ALL ON public.identity_verifications TO service_role;

-- Erasure contract (t_3498002b registry): the profile-side row is
-- cascade-covered (owned row); the verified_by surface anonymizes like every
-- other grant/designation trail.
INSERT INTO public.privacy_erasure_registry (table_name, user_column, action, rationale) VALUES
  ('identity_verifications', 'verified_by', 'anonymize', 'verification result retained; verifying admin nulled')
ON CONFLICT (table_name, user_column) DO NOTHING;

-- ── 2. The verified facts — one helper each, never inlined (D3) ─────────────

-- The platform phone-verified fact: GoTrue's phone_confirmed_at, read through
-- the 1:1 profile↔auth.users id. Fail closed: a missing row, a NULL profile
-- id, or an unconfirmed phone all read FALSE. This is the single source every
-- Tier 1 gate calls; the custom MFA/phone chain that used to own this space is
-- revoked and never re-granted (20260925000000 / 20261101000000).
CREATE OR REPLACE FUNCTION public.is_phone_verified(p_profile_id uuid)
RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT EXISTS (
        SELECT 1
        FROM auth.users u
        WHERE u.id = p_profile_id
          AND u.phone_confirmed_at IS NOT NULL
    );
    $$;

COMMENT ON FUNCTION public.is_phone_verified(uuid) IS 'Tiered identity verification (t_d934fd07, D3): TRUE only when the platform phone provider has confirmed the account''s phone (auth.users.phone_confirmed_at). Fail closed on missing state. Single source for every Tier 1 gate — never notification_settings.phone_verified (stub-writable), profiles.is_verified (signup flag), or mfa_sessions (forgeable).';

-- The Tier 2 fact: an ACTIVE (revoked_at IS NULL) identity_verifications row.
-- SECURITY DEFINER because the registry is admin-only under RLS — the posts
-- RESTRICTIVE policy must be able to read it as the inserting (non-admin)
-- role, exactly like the minors helpers read profiles.
CREATE OR REPLACE FUNCTION public.has_active_identity_verification(p_profile_id uuid)
RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.identity_verifications iv
        WHERE iv.profile_id = p_profile_id
          AND iv.revoked_at IS NULL
    );
    $$;

COMMENT ON FUNCTION public.has_active_identity_verification(uuid) IS 'Tiered identity verification (t_d934fd07, D4/D5): TRUE when the profile has an ACTIVE identity_verifications row (revoked_at IS NULL). Single source of the Tier 2 org-listing fact; the RESTRICTIVE posts policy and the create_listing_transactional gate both call this, never an inline copy.';

-- Function hygiene (house pattern, 20261101002000 / is_minor precedent):
-- revoke the default PUBLIC grant; authenticated keeps EXECUTE because the
-- posts RESTRICTIVE policy below is evaluated as the inserting role.
REVOKE EXECUTE ON FUNCTION public.is_phone_verified(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_phone_verified(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.has_active_identity_verification(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_identity_verification(uuid) TO authenticated, service_role;

-- ── 3. Tier 2 gate + listing quota inside create_listing_transactional ──────
-- Body is the current definition (20261215150000_image_blocklist_pre_publish,
-- the latest redefinition) verbatim, plus: the Tier 2 gate after validation
-- (keyed on the sanitized postType — the value that gets inserted), the
-- listing quota after that (checked last, so earlier rejections never consume
-- a slot), and the D6 named constants in DECLARE.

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
    v_verdict JSONB;
    -- D6 quota constants (provisional; lift-with-behavior is the playbook's
    -- stated direction). One named site per surface.
    c_quota_listings_per_day CONSTANT integer := 5;
    c_quota_window_ms CONSTANT bigint := 86400000;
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

    -- Tier 2 identity gate (t_d934fd07, D4/D5): organizational-scale listing
    -- types move community-scale food — they require a recorded identity
    -- verification before the listing goes live. Personal types stay open
    -- (Tier 1). The RESTRICTIVE posts policy below is the table-boundary
    -- backstop; this is the RPC choke point with the established error shape.
    IF v_sanitized->>'postType' IN ('foodbank', 'fridge', 'organisation')
       AND NOT public.has_active_identity_verification(p_profile_id) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', jsonb_build_object('code', 'VERIFICATION_REQUIRED', 'message', 'Organizational listings require identity verification before publishing — please contact us to get verified.'),
            'listing', NULL
        );
    END IF;

    -- Tier 1 quota (t_d934fd07, D6): 5 listings/day per account on the
    -- canonical limiter. Fail closed — only allowed=true passes
    -- (signup-velocity precedent). Checked after every content gate so a
    -- rejected request never consumes a slot.
    v_verdict := public.check_rate_limit('listing_created:' || p_profile_id, c_quota_listings_per_day, c_quota_window_ms);
    IF jsonb_typeof(v_verdict) IS DISTINCT FROM 'object'
      OR (v_verdict ->> 'allowed')::boolean IS DISTINCT FROM true THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', jsonb_build_object('code', 'QUOTA_EXCEEDED', 'message', 'Daily limit reached for this action — please try again tomorrow.'),
            'listing', NULL
        );
    END IF;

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

-- Gate 2 (defense in depth): direct authenticated inserts into posts must also
-- clear the Tier 2 org-type gate. RESTRICTIVE = AND-ed with the existing
-- permissive posts_insert_policy and the trust-gate restrictive policy; the
-- new policies drop nothing that was previously legal for personal types.
DROP POLICY IF EXISTS "tier2_identity_gate_org_listings" ON public.posts;
CREATE POLICY "tier2_identity_gate_org_listings" ON public.posts
    AS RESTRICTIVE
    FOR INSERT
    TO authenticated
    WITH CHECK (
        post_type NOT IN ('foodbank', 'fridge', 'organisation')
        OR public.has_active_identity_verification(profile_id)
    );

-- ── 4. Drop the always-true stub (F1) ───────────────────────────────────────
-- verify_phone_for_sms ignored p_verification_code entirely and set
-- notification_settings.phone_verified=true for any p_user_id. Dead from the
-- client side (service_role-only since 20260925000000; never-regrant list of
-- 20261101000000) — dropped, not fixed in place. The platform phone provider
-- (D2) is the sanctioned replacement; its fact lands in auth.users and is read
-- by is_phone_verified above.

DROP FUNCTION IF EXISTS public.verify_phone_for_sms(uuid, text, text);