BEGIN;

CREATE TABLE IF NOT EXISTS public.partner_donation_cards (
  network_key text PRIMARY KEY,
  title text NOT NULL CHECK (btrim(title) <> ''),
  description text NOT NULL CHECK (btrim(description) <> ''),
  handle text NOT NULL CHECK (handle ~ '^@[A-Za-z0-9_-]+$'),
  qr_object text NOT NULL CHECK (qr_object ~ '^partners/[A-Za-z0-9_-]+[.]png$')
);

ALTER TABLE public.partner_donation_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.partner_donation_cards FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.partner_donation_cards TO anon, authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON public.partner_donation_cards TO service_role;
DROP POLICY IF EXISTS read_partner_donation_cards ON public.partner_donation_cards;
CREATE POLICY read_partner_donation_cards ON public.partner_donation_cards FOR SELECT
  TO anon, authenticated USING (true);

INSERT INTO public.partner_donation_cards (network_key, title, description, handle, qr_object)
VALUES (
  'sacramento-pantry-notion',
  'Support the grocery fund',
  'Help Nincompoopery Collective stock Sacramento’s Little Free Pantries.',
  '@nincomp-co',
  'partners/sacramento-venmo.png'
) ON CONFLICT (network_key) DO NOTHING;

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
    p.timezone
   FROM public.posts p
   LEFT JOIN public.partner_donation_cards d
     ON d.network_key = p.network_key AND p.post_type IN ('pantry', 'fridge')
   LEFT JOIN LATERAL public.fuzzed_post_point(p.id) f ON true
   LEFT JOIN public.profiles_public pr ON pr.id = p.profile_id
  WHERE (p.is_active = true);

COMMIT;

NOTIFY pgrst, 'reload schema';
