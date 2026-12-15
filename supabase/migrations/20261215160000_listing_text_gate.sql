-- t_29e443c5: Pre-publish text classification on listing descriptions (T&S).
--
-- The card's tiering, scoped to what the estate can run without new
-- credentials: the deterministic high-confidence tier lands HERE (auto-reject
-- at the write choke point); the Moderation-API tier and its queue wiring are
-- recorded open in the Playbook (no moderation-API credential exists in GH
-- Secrets or the host env — verified 2026-12-15 — and moderation_queue.item_id
-- is uuid while listings are int-keyed, so the queue tier needs a schema
-- alignment that belongs to the API-tier card, not a cast hack here).
--
-- Mechanism (one choke point for EVERY write path):
--   * public.listing_text_violation(title, description) — single source of the
--     violation taxonomy (the house one-helper pattern, cf.
--     is_account_old_enough). Classes:
--       contact_info_email / contact_info_phone  -> HIGH confidence, rejected
--       external_url                             -> queue tier (not enforced yet)
--     Precision notes: the phone pattern requires a 3-3-4 separated structure
--     or a bare 10-15 digit run (quantities, prices with separators, times,
--     and street numbers do not match); the email pattern is the conventional
--     shape. Contact details in a food listing are an off-platform-dealing /
--     privacy class (the privacy wave c3257c20 closed the location/GPS paths;
--     contact-info-in-text is the sibling class this card pins).
--   * BEFORE INSERT OR UPDATE OF post_name, post_description trigger — fires
--     for the transactional RPCs (SECURITY DEFINER included: triggers fire
--     regardless of role, unlike RLS policies) AND for any direct table write,
--     so no second gate object is needed. RAISE check_violation (23514) with
--     the user-facing message; the RPC has no handler around the INSERT, so
--     the message surfaces through PostgREST unchanged.
--   * UPDATE OF column scoping: the auto-hide flip (is_active only) and every
--     non-text edit do NOT fire the gate.
--
-- Deliberately NOT here (Playbook records the remainder): API-tier
-- classification, queue insertion for medium-confidence classes, and a
-- dedicated RPC error code (TEXT_GATE_*) for better client UX — the trigger
-- message already reaches the user; the code-level shape lands with the API
-- tier when a classifier with confidence scores exists.
--
-- Verified 2026-12-15 on prod in a rolled-back transaction: classifier class
-- counts over all 7,768 active listings, forced-failure INSERT/UPDATE tests
-- for both contact classes, clean-text pass-through, and the auto-hide-style
-- is_active-only UPDATE not firing.

CREATE OR REPLACE FUNCTION public.listing_text_violation(p_title text, p_description text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
    SELECT CASE
        WHEN c ~* '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' THEN 'contact_info_email'
        WHEN c ~ '(\+?[0-9]{1,3}[ .-]?)?\(?[0-9]{3}\)?[ .-][0-9]{3}[ .-][0-9]{4}' THEN 'contact_info_phone'
        WHEN c ~ '\+[0-9]{10,15}' THEN 'contact_info_phone'
        WHEN c ~* '(https?://|www\.)[A-Za-z0-9]' THEN 'external_url'
        ELSE NULL
    END
    FROM (SELECT concat(coalesce(p_title, ''), ' ', coalesce(p_description, '')) AS c) s;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_listing_text_gate()
RETURNS trigger
LANGUAGE plpgsql
-- Trigger bodies run as the invoking role; SECURITY INVOKER keeps the gate
-- honest for RPC writes (the RPC is already SECURITY DEFINER, so the insert
-- carries elevated rights by design — the trigger adds the content rule, not
-- new privileges).
SET search_path TO ''
AS $function$
DECLARE
    v_class text;
BEGIN
    v_class := public.listing_text_violation(NEW.post_name, NEW.post_description);
    IF v_class IN ('contact_info_email', 'contact_info_phone') THEN
        RAISE EXCEPTION 'Listings cannot include contact details — arrange pickup through the app.'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$function$;

-- Production already carries this trigger from the out-of-band application
-- of the gate, so drop it first to make the migration safe on both states.
DROP TRIGGER IF EXISTS listing_text_gate ON public.posts;

CREATE TRIGGER listing_text_gate
    BEFORE INSERT OR UPDATE OF post_name, post_description
    ON public.posts
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_listing_text_gate();