-- Deduplicate active foodbank & fridge listings and queue placeholder-only rows for real covers (2026-12-01)
--
-- 1. Deactivates duplicate active foodbank/fridge rows sharing the same
--    (post_type, lower(trim(post_name)), lower(trim(coalesce(post_stripped_address, post_address, '')))),
--    keeping the row with a real non-placeholder image (or lowest id on tie).
-- 2. Enqueues rows without a real cover while retaining their current images.
--    Enrichment replaces a placeholder only after the new image is stored.
-- 3. Adds a partial unique index preventing future duplicate active foodbanks/fridges.

DO $$
DECLARE
  deactivated_count bigint := 0;
  queued_count bigint := 0;
BEGIN
  -- 1. Deactivate duplicate active foodbank/fridge rows
  WITH ranked AS (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY
          post_type,
          lower(trim(post_name)),
          lower(trim(COALESCE(post_stripped_address, post_address, '')))
        ORDER BY
          CASE
            WHEN images IS NOT NULL
              AND array_length(images, 1) > 0
              AND NOT (
                images[1] = ANY (ARRAY[
                  '/placeholders/fridge.jpg',
                  '/placeholders/foodbank.jpg',
                  'https://api.foodshare.club/storage/v1/object/public/assets/listing-reference/894dde9782bab60c989c760adbcd15be6eb0ad8f65e2969d1a3e1f6c27ee9166/fridge.jpg',
                  'https://api.foodshare.club/storage/v1/object/public/assets/listing-reference/90786a0e89ada832fb6dda81264181f822f404f4078709abf1b647ea271d651f/foodbank.jpg'
                ])
              )
            THEN 0
            ELSE 1
          END ASC,
          id ASC
      ) AS rn
    FROM public.posts
    WHERE is_active = true
      AND post_type IN ('foodbank', 'fridge')
      AND NULLIF(btrim(post_name), '') IS NOT NULL
      AND NULLIF(btrim(COALESCE(post_stripped_address, post_address)), '') IS NOT NULL
  )
  UPDATE public.posts p
  SET is_active = false, updated_at = NOW()
  FROM ranked r
  WHERE p.id = r.id
    AND r.rn > 1;

  GET DIAGNOSTICS deactivated_count = ROW_COUNT;
  RAISE NOTICE 'dedupe_foodbanks_and_fridges: deactivated % duplicate row(s)', deactivated_count;

  -- 2. Enqueue rows with missing or placeholder primary covers.
  IF to_regclass('public.listing_enrich_queue') IS NOT NULL THEN
    INSERT INTO public.listing_enrich_queue (post_id)
    SELECT p.id
    FROM public.posts p
    WHERE p.is_active = true
      AND p.post_type IN ('foodbank', 'fridge')
      AND (
        COALESCE(btrim(p.images[1]), '') !~ '^https?://[^/[:space:]]+'
        OR p.images[1] = ANY (ARRAY[
          'https://api.foodshare.club/storage/v1/object/public/assets/listing-reference/894dde9782bab60c989c760adbcd15be6eb0ad8f65e2969d1a3e1f6c27ee9166/fridge.jpg',
          'https://api.foodshare.club/storage/v1/object/public/assets/listing-reference/90786a0e89ada832fb6dda81264181f822f404f4078709abf1b647ea271d651f/foodbank.jpg'
        ])
      )
    ON CONFLICT DO NOTHING;

    GET DIAGNOSTICS queued_count = ROW_COUNT;
    RAISE NOTICE 'dedupe_foodbanks_and_fridges: queued % row(s) for cover enrichment', queued_count;
  END IF;
END $$;

-- 4. Prevent future duplicate active foodbank/fridge listings
CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_unique_active_foodbank_fridge
ON public.posts (
  post_type,
  lower(trim(post_name)),
  lower(trim(COALESCE(post_stripped_address, post_address, '')))
)
WHERE is_active = true
  AND post_type IN ('foodbank', 'fridge')
  AND NULLIF(btrim(post_name), '') IS NOT NULL
  AND NULLIF(btrim(COALESCE(post_stripped_address, post_address)), '') IS NOT NULL;
