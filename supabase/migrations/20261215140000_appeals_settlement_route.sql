-- t_0b520ba8: DSA Art. 20(5) + Art. 21(1) — every appeal decision carries the
-- external settlement route.
--
-- Legal basis (Reg. (EU) 2022/2065, EUR-Lex text verified 2026-12-15):
--   Art. 20(5): providers "shall inform complainants without undue delay of
--     their reasoned decision in respect of the information to which the
--     complaint relates and of the possibility of out-of-court dispute
--     settlement provided for in Article 21 and other available possibilities
--     for redress."
--   Art. 21(1) second subparagraph: information about the possibility to have
--     access to an out-of-court dispute settlement must be "easily accessible
--     on their online interface, clear and user-friendly."
--   Art. 21(8): the Commission publishes the list of certified bodies; the
--     live list (last update 2026-11-06, verified 2026-12-15) is the link the
--     notice carries.
--
-- The appeals row IS the reasoned-decision record for the complaint lane (the
-- channel itself was verified by t_326b255f). The guarantee is a DB trigger,
-- not a handler convention: the admin decision queue does not exist yet (open
-- playbook item), so every writer of a decision — direct admin SQL today, the
-- future queue, the service role — gets the stamp for free. A writer that
-- supplies its own non-empty settlement_route keeps it; the stamp fills the
-- gap, it never overrides a deliberate text.
--
-- The standardized text (single source: public.appeal_settlement_route_text())
-- names the mechanism, links the Commission's certified-bodies list, states the
-- judicial-redress right, and gives the point of contact (contact@foodshare.club,
-- the /contact page's channel). It does NOT designate a specific certified
-- body — designation is an operator decision (open item on the card + playbook).
--
-- Backfill: decided rows that pre-date the column are stamped by the trigger on
-- a no-op SET (the text stays single-sourced — the backfill never duplicates
-- it). Side effect: the appeals_updated_at trigger bumps those rows' updated_at.

ALTER TABLE public.appeals ADD COLUMN settlement_route text;

COMMENT ON COLUMN public.appeals.settlement_route IS 'External settlement route carried by the decision (DSA Art. 20(5)/21(1)): trigger-stamped on every decided appeal (upheld/rejected/closed); a moderator-supplied non-empty value is kept.';

-- Single source of truth for the standardized text, shared by the stamp
-- trigger and the backfill. English today; translation happens at
-- notice-render (same posture as moderation_actions.statement_of_reasons).
CREATE OR REPLACE FUNCTION public.appeal_settlement_route_text()
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
    AS $$
    SELECT 'Your appeal has been decided. If you disagree with this decision, you may refer the dispute to a certified out-of-court dispute settlement body under Article 21 of the EU Digital Services Act (Regulation (EU) 2022/2065). The European Commission''s current list of certified bodies is at https://digital-strategy.ec.europa.eu/en/policies/dsa-out-court-dispute-settlement — you may choose any body on that list. You also keep the right to bring proceedings before a court at any stage. Questions about this decision: contact@foodshare.club'
$$;

COMMENT ON FUNCTION public.appeal_settlement_route_text() IS 'The standardized DSA Art. 20(5)/21(1) settlement-route text carried on every decided appeal. Single source for the stamp trigger and the backfill.';

-- Decided statuses mirror appeals_status_check; the stamp fires on the
-- transition into (or persistence of) any of them.
CREATE OR REPLACE FUNCTION public.stamp_appeal_settlement_route()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NEW.status IN ('upheld', 'rejected', 'closed')
       AND (NEW.settlement_route IS NULL OR btrim(NEW.settlement_route) = '') THEN
        NEW.settlement_route := public.appeal_settlement_route_text();
    END IF;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.stamp_appeal_settlement_route() IS 'Guarantee for t_0b520ba8: every decided appeal carries the external settlement route (DSA Art. 20(5)/21(1)). Stamps the standardized text when a decision row reaches an decided status with an empty route; a non-empty value is never overridden.';

CREATE TRIGGER appeals_settlement_route_stamp
    BEFORE INSERT OR UPDATE ON public.appeals
    FOR EACH ROW EXECUTE FUNCTION public.stamp_appeal_settlement_route();

-- Backfill decided rows that pre-date the column. The no-op SET fires the
-- row triggers, which stamp the standardized text.
UPDATE public.appeals
   SET status = status
 WHERE status IN ('upheld', 'rejected', 'closed')
   AND settlement_route IS NULL;

-- Second guarantee: a decided row without a usable settlement route fails the
-- constraint. The trigger stamps before constraint evaluation, so this fires
-- only if the stamp was bypassed or a writer emptied the text. Bounds mirror
-- moderation_actions.statement_of_reasons (10..2000).
ALTER TABLE public.appeals ADD CONSTRAINT appeals_settlement_route_check CHECK (
    (status NOT IN ('upheld', 'rejected', 'closed'))
    OR (settlement_route IS NOT NULL AND char_length(settlement_route) BETWEEN 10 AND 2000)
);