-- t_a34aa808: blind-reveal exchange reviews (T&S).
--
-- Spec: "Both sides submit independently; neither sees the other until
-- both submit or window expires."
--
-- Why a new table: `reviews` is post-scoped and world-readable (its RLS
-- SELECT policy is `USING (true)`) — it backs the public listing-rating
-- aggregate. Pairwise exchange reviews are private until revealed; putting
-- them in `reviews` would either leak them or blind the public aggregate.
--
-- Reveal rule (single source: exchange_review_is_revealed):
--   a review is visible to its author always, and to the room's other
--   participant once (a) both sides have submitted for the room, or
--   (b) 72 hours have elapsed since the room's first submission. `rooms`
--   carries no completion timestamp (the complete action stamps chat
--   messages only), so the first submission is the only durable anchor;
--   the window expiry stops a side that never responds from hiding the
--   other's review forever.
--
-- Write path: api-v1-reviews POST (roomId mode) runs as the user's JWT.
-- The INSERT policy pins reviewer = auth.uid() and reviewee to the room's
-- other participant, so a client can review neither a stranger nor itself.
-- The BEFORE INSERT trigger re-checks the pair invariant for writers that
-- bypass RLS (service_role). No notification fires on insert: a "you got
-- a review" ping would leak the existence of a blind review.

CREATE TABLE public.exchange_reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    room_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    reviewee_id uuid NOT NULL,
    rating smallint NOT NULL,
    feedback text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT exchange_reviews_pkey PRIMARY KEY (id),
    CONSTRAINT exchange_reviews_room_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE,
    CONSTRAINT exchange_reviews_reviewer_fkey FOREIGN KEY (reviewer_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT exchange_reviews_reviewee_fkey FOREIGN KEY (reviewee_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT exchange_reviews_room_reviewer_unique UNIQUE (room_id, reviewer_id),
    CONSTRAINT exchange_reviews_rating_check CHECK ((rating >= 1) AND (rating <= 5)),
    CONSTRAINT exchange_reviews_feedback_length_check CHECK ((char_length(feedback) <= 500)),
    CONSTRAINT exchange_reviews_not_self_check CHECK ((reviewer_id <> reviewee_id))
);

COMMENT ON TABLE public.exchange_reviews IS 'Pairwise blind-reveal reviews between the two participants of a food exchange (room). Private until both sides submit or the 72h window expires (exchange_review_is_revealed). Written through api-v1-reviews; never world-readable like `reviews`.';
COMMENT ON COLUMN public.exchange_reviews.room_id IS 'The exchange (room) the review pair belongs to. One review per side per room (exchange_reviews_room_reviewer_unique).';
COMMENT ON COLUMN public.exchange_reviews.reviewee_id IS 'The other room participant. Derived server-side from the room row — never trusted from the client.';
COMMENT ON COLUMN public.exchange_reviews.rating IS '1-5, same scale as the public reviews table (REVIEW.rating).';

CREATE INDEX exchange_reviews_reviewee_idx ON public.exchange_reviews USING btree (reviewee_id);

-- Reveal predicate — the single source for "is the counterpart's review
-- visible now". SECURITY DEFINER + empty search_path + qualified names per
-- the 20261215090000 pinning rule; the policy below calls it as the
-- querying role, so an invoker-role read of exchange_reviews would
-- otherwise recurse through the same SELECT policy.
CREATE OR REPLACE FUNCTION public.exchange_review_is_revealed(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.exchange_reviews er
        WHERE er.room_id = p_room_id
        GROUP BY er.room_id
        HAVING count(*) >= 2
            OR min(er.created_at) <= now() - interval '72 hours'
    );
$$;

COMMENT ON FUNCTION public.exchange_review_is_revealed(uuid) IS 'True when a room''s exchange reviews are revealed to both sides: both participants submitted (count >= 2) or the 72h window since the first submission has expired. Used by the exchange_reviews SELECT policy and the api-v1-reviews GET roomId branch.';

-- Pair invariant for writers that bypass RLS (service_role, future RPCs):
-- reviewer and reviewee must be exactly the room's two participants.
CREATE OR REPLACE FUNCTION public.exchange_reviews_validate_pair()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.rooms r
        WHERE r.id = NEW.room_id
          AND ((r.sharer = NEW.reviewer_id AND r.requester = NEW.reviewee_id)
            OR (r.requester = NEW.reviewer_id AND r.sharer = NEW.reviewee_id))
    ) THEN
        RAISE exception 'exchange review must be between the two room participants'
            USING errcode = '23514';
    END IF;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.exchange_reviews_validate_pair() IS 'BEFORE INSERT trigger guard: reviewer/reviewee must be the room''s sharer/requester pair. Catches service-role writes that RLS never sees.';

CREATE TRIGGER exchange_reviews_validate_pair
    BEFORE INSERT ON public.exchange_reviews
    FOR EACH ROW EXECUTE FUNCTION public.exchange_reviews_validate_pair();

ALTER TABLE public.exchange_reviews ENABLE ROW LEVEL SECURITY;

-- Visibility: the author always sees their own review; the counterpart
-- sees it only once revealed. Non-participants see nothing (no policy).
CREATE POLICY "authors and revealed counterparts see exchange reviews"
    ON public.exchange_reviews FOR SELECT TO authenticated
    USING (
        reviewer_id = (SELECT auth.uid())
        OR (
            public.exchange_review_is_revealed(room_id)
            AND EXISTS (
                SELECT 1
                FROM public.rooms r
                WHERE r.id = exchange_reviews.room_id
                  AND (r.sharer = (SELECT auth.uid()) OR r.requester = (SELECT auth.uid()))
            )
        )
    );

-- Write: reviewer must be the caller and reviewee must be the room's
-- other participant. Self-review is also blocked by the table CHECK; this
-- is the pair boundary, not just the self boundary.
CREATE POLICY "room participants submit exchange reviews"
    ON public.exchange_reviews FOR INSERT TO authenticated
    WITH CHECK (
        reviewer_id = (SELECT auth.uid())
        AND EXISTS (
            SELECT 1
            FROM public.rooms r
            WHERE r.id = exchange_reviews.room_id
              AND ((r.sharer = (SELECT auth.uid()) AND r.requester = reviewee_id)
                OR (r.requester = (SELECT auth.uid()) AND r.sharer = reviewee_id))
        )
    );

-- No UPDATE/DELETE policy: reviews are immutable through client roles
-- (moderation takedown is a service_role path). Default privileges grant
-- authenticated ALL on new tables, so the destructive verbs must be
-- revoked explicitly (test-posts-column-privileges pins this).
REVOKE ALL ON public.exchange_reviews FROM PUBLIC, anon;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
    ON public.exchange_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.exchange_reviews TO authenticated;
GRANT ALL ON public.exchange_reviews TO service_role;

-- The policy helper is called as the querying role: authenticated needs
-- EXECUTE (same reasoning as the is_admin policy-helper grant in the
-- 20261101000000 lockdown). anon never queries the table.
REVOKE EXECUTE ON FUNCTION public.exchange_review_is_revealed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exchange_review_is_revealed(uuid) TO authenticated;