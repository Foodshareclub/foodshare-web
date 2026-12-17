-- t_ca445aa1: food-safety fields on listings.
--
-- prepared_at / use_by are calendar dates (date-only semantics, locale-formatted
-- in the UI); storage_instructions is bounded free text (edge caps at 2000 chars).
-- posts_with_location and search_food_items carry explicit column lists, so both
-- are recreated here with the new columns (house pattern) to surface the fields
-- on listing cards and in search results.

BEGIN;

ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS prepared_at date;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS use_by date;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS storage_instructions text;

-- A use-by date must not precede the prepared date when both are present.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'posts_use_by_after_prepared_at'
  ) THEN
    ALTER TABLE public.posts ADD CONSTRAINT posts_use_by_after_prepared_at
      CHECK (use_by IS NULL OR prepared_at IS NULL OR use_by >= prepared_at);
  END IF;
END $$;

COMMENT ON COLUMN public.posts.prepared_at IS 'Date the food was prepared (t_ca445aa1).';
COMMENT ON COLUMN public.posts.use_by IS 'Use-by / best-before date for the listing (t_ca445aa1).';
COMMENT ON COLUMN public.posts.storage_instructions IS 'Storage instructions supplied by the lister (t_ca445aa1).';

CREATE OR REPLACE VIEW public.posts_with_location WITH (security_invoker='true') AS
 SELECT p.id,
    p.post_name,
    p.post_description,
    p.post_type,
    public.public_post_address(p.post_type, p.post_stripped_address) AS post_address,
    public.public_post_address(p.post_type, p.post_stripped_address) AS post_stripped_address,
    p.quantity,
    p.pickup_time,
    p.is_active,
    p.is_arranged,
    p.created_at,
    p.updated_at,
    p.profile_id,
    p.images,
    p.post_views,
    NULL::extensions.geography(Point,4326) AS location,
    CASE
      WHEN f.latitude IS NULL THEN NULL
      ELSE jsonb_build_object(
        'type', 'Point',
        'coordinates', jsonb_build_array(f.longitude, f.latitude)
      )
    END AS location_json,
    f.latitude,
    f.longitude,
    p.category_id,
    p.tags,
    CASE
      WHEN d.network_key IS NOT NULL THEN coalesce(p.metadata, '{}'::jsonb) ||
        jsonb_build_object('donationCard', jsonb_build_object(
          'title', d.title, 'description', d.description, 'handle', d.handle,
          'url', 'https://venmo.com/u/' || substr(d.handle, 2),
          'qrImageUrl', 'https://api.foodshare.club/storage/v1/object/public/assets/' || d.qr_object
        ))
      ELSE p.metadata - 'donationCard'
    END AS metadata,
    p.fridge_id,
    p.has_pantry,
    p.available_hours,
    p.location_type,
    p.condition,
    p.post_slug,
    p.post_slug AS slug,
    concat(p.id::text, '-', p.post_slug) AS canonical_slug,
    p.sync_version,
    p.expires_at,
    p.version,
    p.post_arranged_at,
    p.post_like_counter,
    (NOT public.is_public_place_post_type(p.post_type)) AS coordinates_approximate,
    CASE
      WHEN p.post_type = 'volunteer' THEN COALESCE(
        NULLIF(concat_ws(' ', NULLIF(TRIM(pr.first_name), ''), NULLIF(TRIM(pr.second_name), '')), ''),
        NULLIF(TRIM(pr.nickname), ''),
        'Community Member'
      )
      ELSE COALESCE(
        NULLIF(TRIM(split_part(pr.first_name, ' ', 1)), ''),
        NULLIF(TRIM(pr.nickname), ''),
        'Community Member'
      )
    END AS author_name,
    pr.avatar_url AS author_avatar_url,
    p.partner_status,
    p.network_key,
    p.opening_hours,
    p.timezone,
    p.prepared_at,
    p.use_by,
    p.storage_instructions
   FROM public.posts p
   LEFT JOIN public.partner_donation_cards d
     ON d.network_key = p.network_key AND p.post_type IN ('pantry', 'fridge')
   LEFT JOIN LATERAL public.fuzzed_post_point(p.id) f ON true
   LEFT JOIN public.profiles_public pr ON pr.id = p.profile_id
  WHERE (p.is_active = true);

CREATE OR REPLACE FUNCTION public.search_food_items(
  p_latitude double precision,
  p_longitude double precision,
  p_radius_km double precision DEFAULT 25,
  p_search_query text DEFAULT NULL::text,
  p_category_id integer DEFAULT NULL::integer,
  p_post_type text DEFAULT NULL::text,
  p_available_only boolean DEFAULT false,
  p_arranged_only boolean DEFAULT false,
  p_sort_by text DEFAULT 'distance'::text,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER STABLE
    SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  v_user_point extensions.geography;
  v_items jsonb;
  v_total_count integer;
  v_category_breakdown jsonb;
  v_result jsonb;
BEGIN
  IF p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude < -90 OR p_latitude > 90
     OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Invalid coordinates: lat=%, lng=%', p_latitude, p_longitude
      USING ERRCODE = '23401';
  END IF;

  IF p_radius_km IS NULL OR p_radius_km <= 0 OR p_radius_km > 805 THEN
    p_radius_km := 25;
  END IF;

  IF p_limit IS NULL OR p_limit <= 0 OR p_limit > 100 THEN
    p_limit := 20;
  END IF;

  IF p_offset IS NULL OR p_offset < 0 THEN
    p_offset := 0;
  END IF;

  v_user_point := extensions.ST_SetSRID(
    extensions.ST_MakePoint(p_longitude, p_latitude), 4326
  )::extensions.geography;

  WITH filtered_posts AS (
    SELECT
      v.id,
      v.profile_id,
      v.post_name,
      v.post_description,
      v.post_type,
      v.images,
      v.is_active,
      v.is_arranged,
      v.post_views,
      v.post_like_counter,
      v.latitude,
      v.longitude,
      v.post_address,
      v.post_stripped_address,
      v.pickup_time,
      v.created_at,
      v.updated_at,
      v.category_id,
      v.coordinates_approximate,
      v.prepared_at,
      v.use_by,
      v.storage_instructions,
      extensions.ST_Distance(
        extensions.ST_SetSRID(
          extensions.ST_MakePoint(v.longitude, v.latitude), 4326
        )::extensions.geography,
        v_user_point
      ) / 1000.0 AS distance_km
    FROM public.posts_with_location v
    WHERE v.latitude IS NOT NULL
      AND v.longitude IS NOT NULL
      AND extensions.ST_DWithin(
        v_user_point,
        extensions.ST_SetSRID(
          extensions.ST_MakePoint(v.longitude, v.latitude), 4326
        )::extensions.geography,
        p_radius_km * 1000
      )
      AND (
        p_search_query IS NULL
        OR p_search_query = ''
        OR v.post_name ILIKE '%' || p_search_query || '%'
        OR v.post_description ILIKE '%' || p_search_query || '%'
        OR v.post_address ILIKE '%' || p_search_query || '%'
      )
      AND (p_category_id IS NULL OR v.category_id = p_category_id)
      AND (p_post_type IS NULL OR v.post_type = p_post_type)
      AND (NOT p_available_only OR v.is_arranged = FALSE)
      AND (NOT p_arranged_only OR v.is_arranged = TRUE)
  ),
  sorted_posts AS (
    SELECT *
    FROM filtered_posts
    ORDER BY
      CASE WHEN p_sort_by = 'distance' THEN distance_km END ASC NULLS LAST,
      CASE WHEN p_sort_by = 'newest' THEN created_at END DESC NULLS LAST,
      CASE WHEN p_sort_by = 'oldest' THEN created_at END ASC NULLS LAST,
      CASE WHEN p_sort_by = 'popular' THEN post_views END DESC NULLS LAST
  ),
  paginated_posts AS (
    SELECT *
    FROM sorted_posts
    LIMIT p_limit
    OFFSET p_offset
  )
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', pp.id,
      'profile_id', pp.profile_id,
      'post_name', pp.post_name,
      'post_description', pp.post_description,
      'post_type', pp.post_type,
      'images', pp.images,
      'is_active', pp.is_active,
      'is_arranged', pp.is_arranged,
      'post_views', pp.post_views,
      'post_like_counter', pp.post_like_counter,
      'latitude', pp.latitude,
      'longitude', pp.longitude,
      'post_address', pp.post_address,
      'post_stripped_address', pp.post_stripped_address,
      'pickup_time', pp.pickup_time,
      'created_at', pp.created_at,
      'updated_at', pp.updated_at,
      'category_id', pp.category_id,
      'distance_km', ROUND(pp.distance_km::numeric, 2),
      'coordinates_approximate', pp.coordinates_approximate,
      'prepared_at', pp.prepared_at,
      'use_by', pp.use_by,
      'storage_instructions', pp.storage_instructions
    )
  ), '[]'::jsonb)
  INTO v_items
  FROM paginated_posts pp;

  WITH filtered_posts AS (
    SELECT v.post_type
    FROM public.posts_with_location v
    WHERE v.latitude IS NOT NULL
      AND v.longitude IS NOT NULL
      AND extensions.ST_DWithin(
        v_user_point,
        extensions.ST_SetSRID(
          extensions.ST_MakePoint(v.longitude, v.latitude), 4326
        )::extensions.geography,
        p_radius_km * 1000
      )
      AND (
        p_search_query IS NULL
        OR p_search_query = ''
        OR v.post_name ILIKE '%' || p_search_query || '%'
        OR v.post_description ILIKE '%' || p_search_query || '%'
        OR v.post_address ILIKE '%' || p_search_query || '%'
      )
      AND (p_category_id IS NULL OR v.category_id = p_category_id)
      AND (p_post_type IS NULL OR v.post_type = p_post_type)
      AND (NOT p_available_only OR v.is_arranged = FALSE)
      AND (NOT p_arranged_only OR v.is_arranged = TRUE)
  )
  SELECT COALESCE(jsonb_object_agg(post_type, count), '{}'::jsonb),
         COALESCE(SUM(count), 0)::integer
  INTO v_category_breakdown, v_total_count
  FROM (
    SELECT post_type, COUNT(*)::integer AS count
    FROM filtered_posts
    GROUP BY post_type
  ) breakdown;

  v_result := jsonb_build_object(
    'items', v_items,
    'totalCount', v_total_count,
    'categoryBreakdown', v_category_breakdown,
    'hasMore', (p_offset + p_limit) < v_total_count
  );

  RETURN v_result;
END;
$$;;

-- Keep exact-location search service-role-only after replacing the function.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'search_food_items'
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      r.oid::regprocedure
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION %s TO service_role',
      r.oid::regprocedure
    );
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
