-- t_9645d8f0: volunteer food-safety training acknowledgement
-- (app-side follow-up to t_72709523, whose docs/foodsafety/
-- VOLUNTEER_TRAINING_MODULE.md this records acknowledgement of).
--
-- Per account: NULL = not acknowledged; the first acknowledgement wins
-- (re-training does not overwrite the original record).
--
-- The column is deliberately NOT added to the profiles_public projection:
-- the acknowledgement timestamp is account-private (profiles reads are
-- owner/admin-only since 20261010000000_profiles_public_projection), so no
-- public view change is made and no read path through a view needs it.
--
-- Writes go through mark_food_safety_training_acknowledged() below -- one
-- server-side action shared by the mobile clients and web -- instead of a
-- client-supplied timestamp. SECURITY INVOKER keeps the baseline policy
-- "Allow users to update their own profiles" (id = auth.uid()) in force,
-- so a caller can only ever stamp their own row.

BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS food_safety_training_acknowledged_at timestamptz;

COMMENT ON COLUMN public.profiles.food_safety_training_acknowledged_at IS
  'When the volunteer acknowledged the food-safety training module (t_9645d8f0). NULL = not acknowledged.';

CREATE OR REPLACE FUNCTION public.mark_food_safety_training_acknowledged()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.profiles
     SET food_safety_training_acknowledged_at = now()
   WHERE id = auth.uid()
     AND food_safety_training_acknowledged_at IS NULL;
END;
$$;

COMMENT ON FUNCTION public.mark_food_safety_training_acknowledged() IS
  'Records the signed-in caller''s food-safety training acknowledgement (first wins), scoped to their own profile row by RLS (t_9645d8f0).';

REVOKE EXECUTE ON FUNCTION public.mark_food_safety_training_acknowledged() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_food_safety_training_acknowledged() TO authenticated;

COMMIT;