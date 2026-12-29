-- t_8b70ac9c: abuse-signal fusion gate for claim spam (attestation + behaviour).
--
-- The Play Integrity gate (t_0eb37326, 20261216220000) is a per-request
-- binary verdict: a declaring Android client either presents a verifiable
-- token or is refused under enforce; everyone else passes through untouched.
-- That closes the "no attestation at all" surface but not the spammer who
-- does present a valid token from a real device, or the web client that
-- never declares. This migration adds the server-side state the fusion gate
-- (_shared/claim-fusion.ts) needs:
--
--   1. security.claim_fusion_policy — singleton enforcement policy.
--      default_mode: 'off' | 'shadow' | 'enforce'. Seed is 'shadow': the
--      fusion gate measures before it blocks, and the flip to 'enforce' is
--      gated on the measured false-positive rate (docs/claim-fusion.md).
--      Threshold columns are the scoring policy — tunable per rollout wave
--      without a code change; every column is CHECK-bounded.
--   2. security.claim_fusion_checks — the attempt ledger and audit trail:
--      one row per scored claim attempt (decision allow / deny / would_deny /
--      pass_through, score, reason list, signal snapshot). Doubles as the
--      prior-denial signal source (repeat attempts after an enforce denial).
--   3. public.rooms.created_at — rooms had no creation timestamp (the
--      analytics view aliases last_message_time AS created_at, which moves
--      with every message). Claim velocity — the primary behaviour signal —
--      needs the true creation time. Backfilled from last_message_time, the
--      best available approximation for pre-migration rows (documented
--      residual in docs/claim-fusion.md).
--
-- Posture: the two security.* tables are service-role-only (RLS enabled, no
-- policies, revoked from PUBLIC/anon/authenticated — house pattern cf.
-- security.play_integrity_policy). rooms.created_at is a column on an
-- existing table with existing policies; no access change.

BEGIN;

-- ── 1. Policy singleton ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS security.claim_fusion_policy (
  id boolean PRIMARY KEY DEFAULT true CONSTRAINT claim_fusion_policy_singleton CHECK (id),
  default_mode text NOT NULL DEFAULT 'shadow'
    CONSTRAINT claim_fusion_policy_mode_check CHECK (default_mode IN ('off', 'shadow', 'enforce')),
  -- Scoring thresholds (docs/claim-fusion.md §Scoring). Bounds are
  -- sanity rails, not policy: a misconfiguration inside the rails still
  -- only changes scoring, never grants access.
  velocity_high integer NOT NULL DEFAULT 12
    CONSTRAINT claim_fusion_velocity_high_check CHECK (velocity_high BETWEEN 1 AND 1000),
  velocity_critical integer NOT NULL DEFAULT 30
    CONSTRAINT claim_fusion_velocity_critical_check CHECK (velocity_critical BETWEEN 1 AND 2000),
  sharers_high integer NOT NULL DEFAULT 8
    CONSTRAINT claim_fusion_sharers_high_check CHECK (sharers_high BETWEEN 1 AND 500),
  sharers_critical integer NOT NULL DEFAULT 20
    CONSTRAINT claim_fusion_sharers_critical_check CHECK (sharers_critical BETWEEN 1 AND 1000),
  new_account_hours integer NOT NULL DEFAULT 48
    CONSTRAINT claim_fusion_new_account_hours_check CHECK (new_account_hours BETWEEN 1 AND 8760),
  repeat_denial_hours integer NOT NULL DEFAULT 72
    CONSTRAINT claim_fusion_repeat_denial_hours_check CHECK (repeat_denial_hours BETWEEN 1 AND 8760),
  review_score integer NOT NULL DEFAULT 8
    CONSTRAINT claim_fusion_review_score_check CHECK (review_score BETWEEN 1 AND 100),
  block_score integer NOT NULL DEFAULT 12
    CONSTRAINT claim_fusion_block_score_check CHECK (block_score BETWEEN 1 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE security.claim_fusion_policy IS
  'Claim-fusion enforcement policy singleton (t_8b70ac9c). mode: off/shadow/enforce; threshold columns are the scoring policy. Seed shadow: measure FP rate before the enforce flip.';

INSERT INTO security.claim_fusion_policy (id, default_mode)
VALUES (true, 'shadow')
ON CONFLICT (id) DO NOTHING;

-- ── 2. Attempt ledger / audit trail ─────────────────────────────────────────

CREATE TABLE IF NOT EXISTS security.claim_fusion_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid,
  post_id bigint,
  sharer_id uuid,
  mode text NOT NULL
    CONSTRAINT claim_fusion_checks_mode_check CHECK (mode IN ('off', 'shadow', 'enforce')),
  decision text NOT NULL
    CONSTRAINT claim_fusion_checks_decision_check CHECK (decision IN ('allow', 'deny', 'would_deny', 'pass_through')),
  score integer NOT NULL
    CONSTRAINT claim_fusion_checks_score_check CHECK (score BETWEEN -100 AND 100),
  reasons text[],
  signals jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS claim_fusion_checks_user_created_idx
  ON security.claim_fusion_checks (user_id, created_at DESC);

COMMENT ON TABLE security.claim_fusion_checks IS
  'Audit + attempt ledger for the claim-fusion gate (t_8b70ac9c). One row per scored claim attempt. would_deny = shadow-mode refusal that was allowed; the enforce-flip decision reads this table''s would_deny volume and the measured FP rate.';

-- ── 3. rooms.created_at — the velocity signal source ────────────────────────

ALTER TABLE public.rooms ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- Backfill: last_message_time is the only historical timestamp on rooms and
-- is a good approximation for the creation time of rows that never received a
-- follow-up message; for rows that did, it over-estimates creation time
-- (documented residual). New inserts take the column default (now()).
UPDATE public.rooms SET created_at = last_message_time;

-- The new index covers every scan the old requester-only index served, so
-- the old one is dead weight on every write (contract-drift rule).
DROP INDEX IF EXISTS public.idx_rooms_requester;

CREATE INDEX IF NOT EXISTS rooms_requester_created_at_idx
  ON public.rooms (requester, created_at DESC);

COMMENT ON COLUMN public.rooms.created_at IS
  'Room creation time (t_8b70ac9c). Backfilled from last_message_time for pre-migration rows; the claim-velocity signal and any creation-time analytics must read this column, not last_message_time.';

-- ── 4. Access: security tables service-role only (house pattern) ────────────

ALTER TABLE security.claim_fusion_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE security.claim_fusion_checks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON security.claim_fusion_policy FROM PUBLIC, anon, authenticated;
REVOKE ALL ON security.claim_fusion_checks FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA security TO service_role;
GRANT SELECT, INSERT, UPDATE ON security.claim_fusion_policy TO service_role;
GRANT SELECT, INSERT ON security.claim_fusion_checks TO service_role;

COMMIT;