-- t_b6d1cefc: post_reports INSERT column grants — closes the client ai_*
-- verdict forgery path (security advisory t_816d0bf5, HIGH).
--
-- The vector (verified at prod, read-only, 2026-12-20): `authenticated` held
-- TABLE-level INSERT on post_reports (the 20260812225000 blanket grant), so
-- any authenticated user could file a report naming ai_confidence /
-- ai_recommended_action / ai_severity_score. The live
-- route_ai_moderation_verdict trigger (20261215200000) routes a forged
-- verdict: 0.95 + hide_post = auto-tier hide of the victim's active listing
-- plus a fabricated DSA Art.17 statement row, up to the 20/24h cap; the
-- 0.70-0.94 band floods the severity-ordered admin queue with forged
-- severity rows. The D4 lane (20261215200000) locked UPDATE to the 5
-- resolution columns but never scoped INSERT — this is the F1 shape
-- (20261106000000, restated in D4) applied to INSERT: a column-level REVOKE
-- alone cannot subtract from a table-level GRANT (privileges are the
-- table-ACL union column-ACL), so the table-level INSERT is revoked and the
-- exact client wire shape granted back.
--
-- The 5-column set is the verified client wire, identical across all three
-- clients: web src/app/actions/reports.ts createPostReport inserts
-- {post_id, reporter_id, reason, description, status}; the app's
-- PostReportInsert (Sources/FoodShare/Features/Reports/Domain/Models/
-- Report.swift) posts the same shape on iOS and Android. A client INSERT
-- naming any other column fails 42501 fail-closed — the intended boundary.
--
-- Deliberately NOT granted: detection_source (machine attribution,
-- t_470d0885's surface; the burst detector writes via SECURITY DEFINER /
-- service_role), reporter_trusted (trigger-stamped, unconditionally
-- overwritten — 20261215130000 D1), the four ai_* verdict columns (the
-- point of the card), moderator_*/resolved_at (the D4 resolution lane is
-- UPDATE-only), id/created_at/updated_at (column defaults, no grant needed).
--
-- Unchanged by design: post_reports RLS policies (insert stays
-- reporter_id = auth.uid()), service_role table-level INSERT (the producer
-- path — the future classifier rides service_role / SECURITY DEFINER), the
-- D4 5-column UPDATE grant, and the tier logic (this card is grants-only;
-- no trigger guard was chosen — the privilege layer is the structural
-- closure, per advisory t_816d0bf5).
--
-- Contract test: supabase/tests/post_reports_insert_grants_contract.sql.

REVOKE INSERT ON public.post_reports FROM PUBLIC, anon, authenticated;
GRANT INSERT (post_id, reporter_id, reason, description, status)
    ON public.post_reports TO authenticated;

-- ── Verify ─────────────────────────────────────────────────────────────────
DO $$
DECLARE bad int;
BEGIN
  -- table-level INSERT is gone from the client roles ...
  IF has_table_privilege('authenticated', 'public.post_reports', 'INSERT') THEN
    RAISE EXCEPTION 'post_reports: authenticated still holds table-level INSERT';
  END IF;
  IF has_table_privilege('anon', 'public.post_reports', 'INSERT') THEN
    RAISE EXCEPTION 'post_reports: anon still holds table-level INSERT';
  END IF;
  -- ... and the exact client wire is granted back ...
  IF NOT (has_column_privilege('authenticated', 'public.post_reports', 'post_id', 'INSERT')
      AND has_column_privilege('authenticated', 'public.post_reports', 'reporter_id', 'INSERT')
      AND has_column_privilege('authenticated', 'public.post_reports', 'reason', 'INSERT')
      AND has_column_privilege('authenticated', 'public.post_reports', 'description', 'INSERT')
      AND has_column_privilege('authenticated', 'public.post_reports', 'status', 'INSERT')) THEN
    RAISE EXCEPTION 'post_reports: authenticated lost the 5-column client wire';
  END IF;
  -- ... the verdict columns stay fail-closed for client roles ...
  SELECT count(*) INTO bad
  FROM (VALUES ('ai_confidence'), ('ai_recommended_action'),
               ('ai_severity_score'), ('ai_analysis')) AS v(col)
  WHERE has_column_privilege('authenticated', 'public.post_reports', v.col, 'INSERT');
  IF bad <> 0 THEN
    RAISE EXCEPTION 'post_reports: authenticated holds INSERT on % verdict column(s)', bad;
  END IF;
  -- ... and service_role keeps the producer lane.
  IF NOT has_table_privilege('service_role', 'public.post_reports', 'INSERT') THEN
    RAISE EXCEPTION 'post_reports: service_role lost table-level INSERT (producer path)';
  END IF;
  -- D4 regression: the UPDATE shape is untouched by this revoke.
  IF has_column_privilege('authenticated', 'public.post_reports', 'ai_confidence', 'UPDATE') THEN
    RAISE EXCEPTION 'post_reports: D4 regression — authenticated holds ai_confidence UPDATE';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.post_reports', 'status', 'UPDATE') THEN
    RAISE EXCEPTION 'post_reports: D4 resolution lane lost (status UPDATE)';
  END IF;
END $$;