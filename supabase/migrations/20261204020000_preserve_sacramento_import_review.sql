-- Preserve reviewed matching and stored covers after partner ownership support.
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
    FROM public.posts AS p
    WHERE p.network_key = v_network_key AND p.metadata->>'notion_source_id' = site."sourceId"::text
    FOR UPDATE;

    IF NOT FOUND THEN
      -- The two reviewed matches already have covers. Confirm they are still
      -- unowned, marked Pantry Only, and adjacent to the exact source address.
      SELECT p.* INTO existing
      FROM public.posts AS p
      WHERE p.network_key IS NULL AND p.is_active AND p.post_type = 'fridge'
        AND lower(btrim(p.post_description)) = 'pantry only'
        AND site."postType" = 'pantry'
        AND (p.id, site."sourceId") IN (
          (2046, '382bb00f-8f3e-8016-a079-c9a9940b4608'::uuid),
          (2197, '382bb00f-8f3e-80a7-b0f3-e12a87b6fa71'::uuid)
        )
        AND lower(split_part(p.post_address, ',', 1)) = lower(split_part(site.address, ',', 1))
        AND extensions.ST_DWithin(p.location, point, 50)
      FOR UPDATE;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.posts AS p
      WHERE p.id IS DISTINCT FROM existing.id AND p.is_active
        AND p.post_type IN ('fridge', 'pantry', 'foodbank')
        AND extensions.ST_DWithin(p.location, point, 50)
    ) THEN
      RAISE EXCEPTION 'Review nearby listing before importing %', site."sourceId";
    END IF;

    cover := coalesce(nullif(site."coverUrl", ''), existing.images[1]);
    IF site."coverUrl" IS NOT NULL AND site."coverUrl" !~
      '^https://api[.]foodshare[.]club/storage/v1/object/public/posts/00000000-0000-0000-0000-000000000001/partner-sacramento/[0-9a-f]{64}[.](jpeg|png|webp|gif)$' THEN
      RAISE EXCEPTION 'Invalid staged cover for %', site."sourceId";
    END IF;
    IF p_live AND NOT coalesce(cover ~ '^https://[^/[:space:]]+/', false) THEN
      RAISE EXCEPTION 'A stored cover is required for %', site."sourceId";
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
