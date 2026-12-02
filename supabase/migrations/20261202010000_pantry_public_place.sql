-- Standalone pantries are public destinations. Mixed sites keep post_type
-- 'fridge' and use has_pantry to identify the additional amenity.
CREATE OR REPLACE FUNCTION public.is_public_place_post_type(p_post_type text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $$
  SELECT coalesce(p_post_type IN ('fridge', 'foodbank', 'pantry'), false);
$$;

COMMENT ON FUNCTION public.is_public_place_post_type(text)
IS 'Post types shown with their exact public address and location: fridges, food banks, and standalone pantries.';

CREATE OR REPLACE FUNCTION public.tg_listing_enrich_enqueue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM unnest(NEW.images) AS image
    WHERE btrim(image) ~ '^https?://[^/[:space:]]+'
  ) OR (TG_OP = 'INSERT' AND public.is_public_place_post_type(NEW.post_type)) THEN
    INSERT INTO public.listing_enrich_queue (post_id)
    VALUES (NEW.id)
    ON CONFLICT (post_id) WHERE status IN ('pending', 'processing') DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
