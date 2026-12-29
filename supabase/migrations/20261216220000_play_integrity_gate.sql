-- t_0eb37326: Play Integrity server-side attestation gate for high-risk actions.
--
-- The estate already decodes Play Integrity tokens in api-v1-attestation
-- (Google decodeIntegrityToken), but no high-risk action ever consulted a
-- verdict: signup (api-v1-auth verify/confirm + apple sign-in), claim (food
-- room creation) and report (forum report) were open to any script that could
-- reach them. This migration adds the server-side state the gate
-- (_shared/play-integrity.ts) needs:
--
--   1. security.play_integrity_policy — singleton enforcement policy.
--      default_mode: 'off' | 'shadow' | 'enforce'. Seed is 'shadow': the
--      gate is fail-closed by construction (every unverifiable request is a
--      refusal under 'enforce'), rollout starts in shadow to measure Android
--      client coverage and secret readiness, and the flip to 'enforce' is a
--      single audited statement (docs/play-integrity.md §Rollout).
--      degraded_until: time-boxed break-glass for Google outages — while set
--      and in the future, enforce degrades to shadow (max 24h, code-enforced
--      cap in the gate module; a stale window expires by itself).
--   2. security.play_integrity_nonces — single-use nonce store. A decoded
--      token is only accepted when its nonce was never consumed; the INSERT
--      (unique PK) is the atomic authority, the pre-check is an optimisation.
--      Closes replay of an intercepted token inside the freshness window.
--   3. security.play_integrity_checks — audit trail of every verdict the gate
--      saw for a declaring client (allow / deny / would_deny), the decision
--      reason, and the verdict inputs. This is the coverage measurement the
--      enforce flip is gated on, and the incident record for shadow-mode
--      abuse. No user data beyond user_id/action.
--
-- Posture: all three tables are service-role-only (RLS enabled, no policies,
-- revoked from PUBLIC/anon/authenticated — house pattern cf.
-- security.login_attempts in 20261128010000). A client cannot read policy,
-- forge a nonce consumption, or scrub audit rows.
--
-- Known residual (documented in docs/play-integrity.md §Residuals): the gate
-- fires only on requests that DECLARE the Android client (x-client-platform:
-- android) or carry a token header; web and legacy app versions do not
-- declare and are untouched until the client wave ships. That is the no-
-- friction contract, and it is a coverage gap by design until then.

BEGIN;

-- ── 1. Policy singleton ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS security.play_integrity_policy (
  id boolean PRIMARY KEY DEFAULT true CONSTRAINT play_integrity_policy_singleton CHECK (id),
  default_mode text NOT NULL DEFAULT 'shadow'
    CONSTRAINT play_integrity_policy_mode_check CHECK (default_mode IN ('off', 'shadow', 'enforce')),
  degraded_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE security.play_integrity_policy IS
  'Play Integrity enforcement policy singleton (t_0eb37326). mode: off/shadow/enforce; degraded_until is the time-boxed Google-outage break-glass — the gate module caps its effect at 24h and a stale window expires by itself.';

INSERT INTO security.play_integrity_policy (id, default_mode)
VALUES (true, 'shadow')
ON CONFLICT (id) DO NOTHING;

-- ── 2. Single-use nonces ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS security.play_integrity_nonces (
  nonce text PRIMARY KEY,
  action text NOT NULL
    CONSTRAINT play_integrity_nonces_action_check CHECK (action IN ('signup', 'claim', 'report')),
  consumed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS play_integrity_nonces_consumed_at_idx
  ON security.play_integrity_nonces (consumed_at);

COMMENT ON TABLE security.play_integrity_nonces IS
  'Single-use Play Integrity nonces (t_0eb37326). Consumed on first successful verification; the unique PK is the atomic replay authority. Rows older than the token freshness window are pruned lazily by the gate.';

-- ── 3. Audit trail ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS security.play_integrity_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  action text NOT NULL
    CONSTRAINT play_integrity_checks_action_check CHECK (action IN ('signup', 'claim', 'report')),
  user_id uuid,
  client_platform text,
  mode text NOT NULL
    CONSTRAINT play_integrity_checks_mode_check CHECK (mode IN ('off', 'shadow', 'enforce')),
  decision text NOT NULL
    CONSTRAINT play_integrity_checks_decision_check CHECK (decision IN ('allow', 'deny', 'would_deny', 'pass_through')),
  reason text,
  device_verdicts text[],
  app_verdict text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS play_integrity_checks_action_created_idx
  ON security.play_integrity_checks (action, created_at DESC);

COMMENT ON TABLE security.play_integrity_checks IS
  'Audit of Play Integrity gate decisions for declaring clients (t_0eb37326). would_deny = shadow-mode refusal that was allowed; this table is the coverage measurement gating the enforce flip.';

-- ── 4. Access: service-role only (house pattern) ────────────────────────────

ALTER TABLE security.play_integrity_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE security.play_integrity_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE security.play_integrity_checks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON security.play_integrity_policy FROM PUBLIC, anon, authenticated;
REVOKE ALL ON security.play_integrity_nonces FROM PUBLIC, anon, authenticated;
REVOKE ALL ON security.play_integrity_checks FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA security TO service_role;
GRANT SELECT, INSERT, UPDATE ON security.play_integrity_policy TO service_role;
GRANT SELECT, INSERT, DELETE ON security.play_integrity_nonces TO service_role;
GRANT SELECT, INSERT ON security.play_integrity_checks TO service_role;

COMMIT;