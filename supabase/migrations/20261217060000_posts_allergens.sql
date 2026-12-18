-- Allergen fields on listings (t_cbde6ef3, foodsafety).
--
-- `posts.allergens` is a nullable multi-select over the nine major allergens
-- named in the card: milk, egg, fish, shellfish, treenut, wheat, peanut, soy,
-- sesame. NULL means "not declared"; an empty array is a valid explicit
-- "none declared". The closed token set is enforced with a CHECK constraint in
-- the house pattern of `posts_condition_check` / `posts_label_check`, so every
-- write path (edge function, RPC, direct SQL) is held to the same vocabulary.
--
-- `posts_with_location` carries an explicit column list, so the view is
-- recreated here (based on its 20261217040000 posts_foodsafety_fields
-- definition plus the new columns); the product API detail/list reads go
-- through the view.

ALTER TABLE public.posts
  ADD COLUMN allergens text[] DEFAULT NULL;

ALTER TABLE public.posts
  ADD CONSTRAINT posts_allergens_check CHECK (
    (allergens IS NULL) OR (allergens <@ '{milk,egg,fish,shellfish,treenut,wheat,peanut,soy,sesame}'::text[])
  );

COMMENT ON COLUMN public.posts.allergens IS
  'Nullable major-allergen multi-select. Allowed tokens: milk, egg, fish, shellfish, treenut, wheat, peanut, soy, sesame. NULL = not declared.';

-- Cross-contact / uncertainty flags (t_69aa2eee leg folded into this card).
-- `may_contain` declares traces via shared preparation (same closed vocabulary
-- as `allergens`); `ingredients_uncertain` is the "uncertain ingredients" flag
-- for mixed prepared foods where the poster cannot guarantee the full list.
ALTER TABLE public.posts
  ADD COLUMN may_contain text[] DEFAULT NULL;

ALTER TABLE public.posts
  ADD CONSTRAINT posts_may_contain_check CHECK (
    (may_contain IS NULL) OR (may_contain <@ '{milk,egg,fish,shellfish,treenut,wheat,peanut,soy,sesame}'::text[])
  );

ALTER TABLE public.posts
  ADD COLUMN ingredients_uncertain boolean DEFAULT false NOT NULL;

COMMENT ON COLUMN public.posts.may_contain IS
  'Nullable cross-contact trace multi-select (shared preparation). Same tokens as allergens. NULL = not declared.';
COMMENT ON COLUMN public.posts.ingredients_uncertain IS
  '"Uncertain ingredients" flag for mixed prepared foods. true = poster cannot guarantee the full ingredient list.';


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
    p.storage_instructions,
    p.allergens,
    p.may_contain,
    p.ingredients_uncertain
   FROM public.posts p
   LEFT JOIN public.partner_donation_cards d
     ON d.network_key = p.network_key AND p.post_type IN ('pantry', 'fridge')
   LEFT JOIN LATERAL public.fuzzed_post_point(p.id) f ON true
   LEFT JOIN public.profiles_public pr ON pr.id = p.profile_id
  WHERE (p.is_active = true);

