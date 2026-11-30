-- ============================================================================
-- Make get_nearby_posts() use the spatial index before fuzzing.
--
-- The public feed filters on the fuzzed latitude/longitude exposed by
-- posts_with_location. Those coordinates are computed by fuzzed_post_point()
-- per row, so starting the query from the view forces the planner to fuzz
-- every active listing: 8,323 function calls, 27,891 shared buffers and
-- 637 ms for a 10 km page around Los Angeles (measured on production). The
-- GiST index on posts.location cannot help because the predicate is on the
-- derived point, not the stored one.
--
-- The fuzzed point is at most 200 m from the stored point, so the query can
-- first ask posts for rows within radius + 200 m. That uses
-- idx_posts_location_gist (121 candidate rows for the same page), and only
-- those rows are hydrated through the view and fuzzed. The exact
-- ST_DWithin(..., radius_meters) on the fuzzed point stays, so the published
-- radius and distance values are unchanged. The same page measured 19.4 ms
-- after the rewrite (32x faster).
--
-- Signature, return type, grants, cursor semantics and row contents are
-- unchanged.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.get_nearby_posts(
  user_lat double precision,
  user_lng double precision,
  radius_meters double precision DEFAULT 64374,
  post_type_filter text DEFAULT NULL::text,
  cursor_distance double precision DEFAULT NULL::double precision,
  cursor_id bigint DEFAULT NULL::bigint,
  page_limit integer DEFAULT 20
) RETURNS TABLE(
  id bigint,
  profile_id uuid,
  post_name text,
  post_description text,
  post_type text,
  post_address text,
  post_stripped_address text,
  location_json jsonb,
  images text[],
  available_hours text,
  is_active boolean,
  is_arranged boolean,
  post_views integer,
  post_like_counter integer,
  condition character varying,
  transportation text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  distance_meters double precision,
  author_name text,
  author_avatar_url text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_requester uuid := auth.uid();
  v_user_point extensions.geography;
BEGIN
  IF user_lat IS NULL OR user_lng IS NULL
     OR user_lat < -90 OR user_lat > 90
     OR user_lng < -180 OR user_lng > 180 THEN
    RAISE EXCEPTION 'Invalid coordinates: lat=%, lng=%', user_lat, user_lng
      USING ERRCODE = '23401';
  END IF;

  IF radius_meters IS NULL OR radius_meters <= 0 OR radius_meters > 805000 THEN
    radius_meters := 64374;
  END IF;

  IF page_limit IS NULL OR page_limit <= 0 OR page_limit > 100 THEN
    page_limit := 20;
  END IF;

  v_user_point := extensions.ST_SetSRID(
    extensions.ST_MakePoint(user_lng, user_lat), 4326
  )::extensions.geography;

  RETURN QUERY
  WITH candidates AS (
    SELECT
      v.id, v.profile_id, v.post_name, v.post_description, v.post_type,
      v.post_address, v.post_stripped_address, v.location_json, v.images,
      v.available_hours, v.is_active, v.is_arranged,
      v.post_views, v.post_like_counter, v.condition, p.transportation,
      v.created_at, v.updated_at,
      extensions.ST_Distance(
        extensions.ST_SetSRID(
          extensions.ST_MakePoint(v.longitude, v.latitude), 4326
        )::extensions.geography,
        v_user_point
      ) AS distance_meters,
      v.author_name,
      v.author_avatar_url
    FROM public.posts p
    JOIN public.posts_with_location v ON v.id = p.id
    WHERE p.is_active = true
      AND p.is_arranged = false
      AND p.location IS NOT NULL
      -- Every fuzzed point is 100-200 m from its stored point, so this keeps
      -- every row whose fuzzed point can be inside the requested radius and
      -- lets idx_posts_location_gist do the work.
      AND extensions.ST_DWithin(p.location, v_user_point, radius_meters + 200)
      AND (post_type_filter IS NULL OR p.post_type = post_type_filter)
      AND (
        v_requester IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM public.blocked_users bu
          WHERE bu.user_id = v_requester
            AND bu.blocked_user_id = p.profile_id
        )
      )
      AND v.latitude IS NOT NULL
      AND v.longitude IS NOT NULL
      -- Exact filter on the fuzzed point: the published radius and distance
      -- contract is the same as before the prefilter.
      AND extensions.ST_DWithin(
        extensions.ST_SetSRID(
          extensions.ST_MakePoint(v.longitude, v.latitude), 4326
        )::extensions.geography,
        v_user_point,
        radius_meters
      )
  )
  SELECT
    c.id, c.profile_id, c.post_name, c.post_description, c.post_type,
    c.post_address, c.post_stripped_address, c.location_json, c.images,
    c.available_hours, c.is_active, c.is_arranged,
    c.post_views, c.post_like_counter, c.condition, c.transportation,
    c.created_at, c.updated_at, c.distance_meters,
    c.author_name, c.author_avatar_url
  FROM candidates c
  WHERE (
    cursor_distance IS NULL
    OR (
      c.distance_meters > cursor_distance
      OR (c.distance_meters = cursor_distance AND c.id < cursor_id)
    )
  )
  ORDER BY c.distance_meters ASC, c.id DESC
  LIMIT page_limit;
END;
$function$;

COMMIT;
