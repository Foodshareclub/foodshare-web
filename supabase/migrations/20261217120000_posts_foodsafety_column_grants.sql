-- Client column grants for the food-safety and allergen listing columns.
--
-- 20261217040000_posts_foodsafety_fields.sql and
-- 20261217060000_posts_allergens.sql added six safe, non-location posts
-- columns and recreated posts_with_location (security_invoker) to expose
-- them. Client roles hold column-level SELECT grants from
-- 20261128030000_live_location_grant_repair.sql, so the new columns need the
-- same grants or anon/authenticated reads of the view fail with
-- "permission denied for table posts". Exact-location columns remain
-- ungranted.
BEGIN;

GRANT SELECT (
  allergens,
  ingredients_uncertain,
  may_contain,
  prepared_at,
  storage_instructions,
  use_by
) ON public.posts TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
