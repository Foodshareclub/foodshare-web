-- t_197f3fa8: Appeals flow (T&S playbook P1, gap G3) — the remedy path.
-- "Every enforcement action must carry a remedy path": a moderated takedown,
-- suspension, or closure is only defensible if the affected member can
-- challenge it. REPORTING_AND_APPEALS.md defines the flow; this table is its
-- record.
--
-- Write path: the ONLY insert path is the api-v1-appeals edge handler, which
-- writes through the service-role client (bypasses RLS) after schema
-- validation, honeypot rejection, and an IP rate limit. There is deliberately
-- NO client-facing INSERT policy: anonymous appellants (closed accounts) and
-- authenticated appellants use the same handler, and the table-level REVOKE
-- below is defense-in-depth under RLS.
--
-- Read path: admins only (is_admin()), same shape as post_reports. The
-- appellant sees their outcome through the enforcement notification, never by
-- querying the table — appeals carry contact details and free text, so they
-- are not self-readable by design.
--
-- No FK on appellant_user_id: an account_closure appeal must survive the
-- closure of the account it appeals (and a deleted profile must not cascade
-- away the audit record). reference_id is text because it points at
-- heterogeneous enforcement artifacts (post_reports.id, forum moderation
-- rows, notifications); the handler does not dereference it.

CREATE TABLE public.appeals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    action_type text NOT NULL,
    reference_id text,
    appellant_user_id uuid,
    contact_email text,
    message text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    moderator_id uuid,
    decision_notes text,
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT appeals_pkey PRIMARY KEY (id),
    CONSTRAINT appeals_action_type_check CHECK ((action_type = ANY (ARRAY['content_removal'::text, 'content_hidden'::text, 'suspension'::text, 'account_closure'::text, 'other'::text]))),
    CONSTRAINT appeals_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'under_review'::text, 'upheld'::text, 'rejected'::text, 'closed'::text]))),
    CONSTRAINT appeals_message_length_check CHECK (((char_length(message) >= 10) AND (char_length(message) <= 2000)))
);

COMMENT ON TABLE public.appeals IS 'Moderation appeals — the remedy path for enforcement actions (T&S playbook gap G3). Written only by the api-v1-appeals service-role handler; readable by admins only.';
COMMENT ON COLUMN public.appeals.action_type IS 'The enforcement class being challenged: content_removal, content_hidden, suspension, account_closure, other.';
COMMENT ON COLUMN public.appeals.reference_id IS 'Optional pointer at the enforcement artifact (post report id, moderation row, notification id). Not dereferenced.';
COMMENT ON COLUMN public.appeals.appellant_user_id IS 'Self-attested link to the appellant account when signed in. A hint for moderators, not an identity proof — appellants whose account was closed have none.';
COMMENT ON COLUMN public.appeals.contact_email IS 'Reply address. Required when appellant_user_id is absent (enforced in the handler); self-attested like the rest of the submission.';
COMMENT ON COLUMN public.appeals.status IS 'pending -> under_review -> upheld | rejected | closed. Decisions carry decision_notes + decided_at; upheld appeals restore the content/account (moderator workflow).';

CREATE OR REPLACE FUNCTION public.update_appeals_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.update_appeals_updated_at() IS 'Keep updated_at current on appeals rows.';

CREATE TRIGGER appeals_updated_at BEFORE UPDATE ON public.appeals FOR EACH ROW EXECUTE FUNCTION public.update_appeals_updated_at();

ALTER TABLE public.appeals ENABLE ROW LEVEL SECURITY;

-- Admins only. No SELECT policy for authenticated non-admins: appeals hold
-- contact details and free text, so the appellant does not read their own
-- appeal back — the enforcement notification carries the outcome.
CREATE POLICY "Admins can view appeals" ON public.appeals FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY "Admins can update appeals" ON public.appeals FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Defense in depth under RLS: client roles hold no write grants at all
-- except the admin-gated UPDATE the decision workflow needs. The service-role
-- handler (BYPASSRLS) is the only INSERT path.
REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.appeals FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.appeals TO authenticated;
GRANT ALL ON public.appeals TO service_role;