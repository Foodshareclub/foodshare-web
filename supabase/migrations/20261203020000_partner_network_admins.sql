-- Migration: partner network admin invites + automatic UID claim & post remapping
-- Allows inviting a partner network coordinator (e.g. nincompoopery.collective@pm.me
-- for sacramento-pantry-notion) by email before they create a FoodShare account, then
-- automatically binding their profile_id and remapping system-owned network posts
-- when they sign up.

CREATE TABLE IF NOT EXISTS public.partner_network_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  network_key text NOT NULL CHECK (btrim(network_key) <> ''),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email <> ''),
  profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  role text NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'editor')),
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.partner_network_admins IS
  'Maps partner-network keys (e.g. sacramento-pantry-notion) to invited emails and claimed FoodShare profile IDs.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_network_admins_network_email
  ON public.partner_network_admins (network_key, email);

CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_network_admins_network_profile
  ON public.partner_network_admins (network_key, profile_id)
  WHERE profile_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_partner_network_admins_profile_id
  ON public.partner_network_admins (profile_id)
  WHERE profile_id IS NOT NULL;

ALTER TABLE public.partner_network_admins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS partner_network_admins_select_own ON public.partner_network_admins;
CREATE POLICY partner_network_admins_select_own
  ON public.partner_network_admins
  FOR SELECT
  TO authenticated
  USING (profile_id = (SELECT auth.uid()));

CREATE OR REPLACE FUNCTION public.is_partner_network_admin(p_network_key text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT p_network_key IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.partner_network_admins pna
       WHERE pna.network_key = p_network_key
         AND pna.profile_id = auth.uid()
     );
$$;

REVOKE ALL ON FUNCTION public.is_partner_network_admin(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_partner_network_admin(text) TO authenticated, service_role;

DROP POLICY IF EXISTS posts_network_admin_select_policy ON public.posts;
CREATE POLICY posts_network_admin_select_policy
  ON public.posts
  FOR SELECT
  TO authenticated
  USING (
    network_key IS NOT NULL
    AND public.is_partner_network_admin(network_key)
  );

DROP POLICY IF EXISTS posts_network_admin_insert_policy ON public.posts;
CREATE POLICY posts_network_admin_insert_policy
  ON public.posts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    profile_id = (SELECT auth.uid())
    AND network_key IS NOT NULL
    AND public.is_partner_network_admin(network_key)
  );

DROP POLICY IF EXISTS posts_network_admin_update_policy ON public.posts;
CREATE POLICY posts_network_admin_update_policy
  ON public.posts
  FOR UPDATE
  TO authenticated
  USING (
    network_key IS NOT NULL
    AND public.is_partner_network_admin(network_key)
  )
  WITH CHECK (
    profile_id = (SELECT auth.uid())
    AND network_key IS NOT NULL
    AND public.is_partner_network_admin(network_key)
  );

CREATE OR REPLACE FUNCTION public.claim_partner_network_admin()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_email text;
  v_claimed record;
  v_system_owner constant uuid := '00000000-0000-0000-0000-000000000001';
BEGIN
  v_email := lower(btrim(coalesce(
    nullif(NEW.email, '-'),
    (SELECT u.email FROM auth.users u WHERE u.id = NEW.id),
    ''
  )));

  IF v_email = '' THEN
    RETURN NEW;
  END IF;

  FOR v_claimed IN
    UPDATE public.partner_network_admins pna
    SET profile_id = NEW.id,
        accepted_at = coalesce(pna.accepted_at, now()),
        updated_at = now()
    WHERE pna.email = v_email
      AND pna.profile_id IS NULL
    RETURNING pna.network_key
  LOOP
    UPDATE public.posts p
    SET profile_id = NEW.id,
        updated_at = now()
    WHERE p.network_key = v_claimed.network_key
      AND p.profile_id = v_system_owner;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_partner_network_admin() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_profiles_claim_partner_network_admin ON public.profiles;
CREATE TRIGGER trg_profiles_claim_partner_network_admin
  AFTER INSERT OR UPDATE OF email ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.claim_partner_network_admin();

-- Invite Nincompoopery Collective for the Sacramento Little Free Pantries network.
INSERT INTO public.partner_network_admins (network_key, email, role)
VALUES ('sacramento-pantry-notion', 'nincompoopery.collective@pm.me', 'admin')
ON CONFLICT (network_key, email) DO NOTHING;

-- Backfill immediately if the invited email already has a FoodShare profile.
DO $$
DECLARE
  v_profile_id uuid;
  v_system_owner constant uuid := '00000000-0000-0000-0000-000000000001';
BEGIN
  SELECT p.id INTO v_profile_id
  FROM public.profiles p
  LEFT JOIN auth.users u ON u.id = p.id
  WHERE lower(btrim(coalesce(nullif(p.email, '-'), u.email, ''))) = 'nincompoopery.collective@pm.me'
  LIMIT 1;

  IF v_profile_id IS NOT NULL THEN
    UPDATE public.partner_network_admins
    SET profile_id = v_profile_id,
        accepted_at = coalesce(accepted_at, now()),
        updated_at = now()
    WHERE network_key = 'sacramento-pantry-notion'
      AND email = 'nincompoopery.collective@pm.me'
      AND profile_id IS NULL;

    UPDATE public.posts
    SET profile_id = v_profile_id,
        updated_at = now()
    WHERE network_key = 'sacramento-pantry-notion'
      AND profile_id = v_system_owner;
  END IF;
END;
$$;

-- Keep apply_sacramento_pantry_import assigning new posts to the claimed network admin once active.
CREATE OR REPLACE FUNCTION public.apply_sacramento_pantry_import(
  p_sites jsonb,
  p_live boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $$
DECLARE
  site record;
  existing public.posts%ROWTYPE;
  point extensions.geography;
  cover text;
  actions jsonb := '[]'::jsonb;
  v_network_key constant text := 'sacramento-pantry-notion';
  owner_id uuid;
BEGIN
  IF jsonb_typeof(p_sites) IS DISTINCT FROM 'array' OR p_live IS NULL THEN
    RAISE EXCEPTION 'Expected an array of reviewed sites and a publication mode';
  END IF;
  IF jsonb_array_length(p_sites) NOT BETWEEN 1 AND 99 THEN
    RAISE EXCEPTION 'Unexpected site count';
  END IF;
  IF jsonb_array_length(p_sites) <> (
    SELECT count(DISTINCT row.value->>'sourceId') FROM jsonb_array_elements(p_sites) AS row
  ) THEN
    RAISE EXCEPTION 'Duplicate or missing directory IDs';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext(v_network_key)) THEN
    RAISE EXCEPTION 'Sacramento pantry import already running';
  END IF;

  SELECT coalesce(
    (
      SELECT pna.profile_id
      FROM public.partner_network_admins pna
      WHERE pna.network_key = v_network_key
        AND pna.profile_id IS NOT NULL
      ORDER BY pna.created_at ASC
      LIMIT 1
    ),
    '00000000-0000-0000-0000-000000000001'::uuid
  ) INTO owner_id;

  FOR site IN SELECT * FROM jsonb_to_recordset(p_sites) AS s(
    "sourceId" uuid, address text, description text, latitude double precision,
    longitude double precision, active boolean, "postType" text, "hasPantry" boolean, "coverUrl" text
  ) LOOP
    IF site.active IS DISTINCT FROM true OR site."postType" IS NULL OR site."postType" NOT IN ('pantry', 'fridge')
       OR site."hasPantry" IS NULL OR (site."postType" = 'pantry' AND site."hasPantry")
       OR nullif(btrim(site.address), '') IS NULL
       OR NOT coalesce(site.latitude BETWEEN 38 AND 39 AND site.longitude BETWEEN -122 AND -120, false) THEN
      RAISE EXCEPTION 'Invalid Sacramento site %', site."sourceId";
    END IF;
    point := extensions.ST_SetSRID(extensions.ST_MakePoint(site.longitude, site.latitude), 4326);
    SELECT p.* INTO existing
    FROM public.posts p
    WHERE p.network_key = v_network_key AND p.metadata->>'notion_source_id' = site."sourceId"::text
    LIMIT 1;
    IF existing.id IS NULL THEN
      SELECT p.* INTO existing
      FROM public.posts p
      WHERE p.network_key IS NULL AND p.is_active AND p.post_type = 'fridge'
        AND extensions.ST_DWithin(p.location, point, 80)
      ORDER BY extensions.ST_Distance(p.location, point)
      LIMIT 1;
    END IF;
    cover := CASE
      WHEN site."coverUrl" IS NULL THEN NULL
      WHEN site."coverUrl" LIKE 'https://api.foodshare.club/storage/v1/object/public/posts/%' THEN site."coverUrl"
      ELSE NULL
    END;
    IF site."coverUrl" IS NOT NULL AND cover IS NULL THEN
      RAISE EXCEPTION 'Unexpected cover URL for %', site."sourceId";
    END IF;
    IF existing.id IS NULL AND cover IS NULL THEN
      RAISE EXCEPTION 'New Sacramento site % requires a cover photo', site."sourceId";
    END IF;

    actions := actions || jsonb_build_array(jsonb_build_object(
      'sourceId', site."sourceId", 'existingId', existing.id,
      'postType', site."postType", 'hasCover', cover IS NOT NULL
    ));
    IF NOT p_live THEN CONTINUE; END IF;

    IF existing.id IS NULL THEN
      INSERT INTO public.posts (
        profile_id, post_name, post_description, post_type, post_address, post_stripped_address,
        has_pantry, is_active, location, images, network_key, partner_status, metadata
      ) VALUES (
        owner_id, split_part(site.address, ',', 1) ||
          CASE WHEN site."postType" = 'fridge' THEN ' Community Fridge' ELSE ' Community Pantry' END,
        coalesce(site.description, ''), site."postType", site.address, site.address,
        site."hasPantry", true, point, ARRAY[cover], v_network_key, 'Active',
        jsonb_build_object('notion_source_id', site."sourceId")
      );
    ELSE
      UPDATE public.posts
      SET post_type = site."postType", has_pantry = site."hasPantry", network_key = v_network_key,
          post_description = coalesce(site.description, ''), post_address = site.address,
          post_stripped_address = site.address, location = point, partner_status = 'Active',
          is_active = true, updated_at = now(),
          images = CASE WHEN site."coverUrl" IS NULL THEN existing.images ELSE ARRAY[cover] END,
          metadata = coalesce(existing.metadata, '{}'::jsonb) ||
            jsonb_build_object('notion_source_id', site."sourceId")
      WHERE id = existing.id;
    END IF;
  END LOOP;
  RETURN actions;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_sacramento_pantry_import(jsonb, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_sacramento_pantry_import(jsonb, boolean) TO service_role;
