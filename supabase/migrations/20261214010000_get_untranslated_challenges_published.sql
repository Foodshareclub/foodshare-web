-- The translation backfill must not spend LLM work on unpublished challenges.
--
-- `get-translations` now applies the publication rule itself, but the
-- onlyUntranslated path called this SECURITY DEFINER RPC and the RPC selected
-- every challenge. A scheduled backfill would then translate drafts that can
-- never be shown. Keep the published-only rule in the SQL source of truth.

CREATE OR REPLACE FUNCTION public.get_untranslated_challenges(
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0
)
RETURNS TABLE(id bigint, challenge_title text, challenge_description text)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  RETURN QUERY
  SELECT c.id, c.challenge_title, c.challenge_description
  FROM challenges c
  WHERE c.challenge_published = true
    AND c.challenge_title IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM dynamic_content_translations dct
      WHERE dct.content_type = 'challenge'
        AND dct.source_text = c.challenge_title
        AND dct.target_locale = 'ru'
    )
  ORDER BY c.challenge_created_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$$;
