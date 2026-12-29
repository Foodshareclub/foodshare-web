/**
 * Claim-fusion gate tests (t_8b70ac9c).
 *
 * Two layers:
 *  1. scoreClaimFusion — the pure scoring contract, exercised over a fixture
 *     corpus of legitimate and spam personas. The corpus doubles as the
 *     false-positive/false-negative measurement: FP rate = legitimate
 *     personas blocked under enforce; FN rate = spam personas allowed.
 *  2. runClaimFusionGate — the full gate with a fake store: mode semantics
 *     (off/shadow/enforce), policy-read-failure degrades to shadow, signal
 *     outages neutralise (never block), audit failure never changes a
 *     decision, and the enforce denial carries the appeal path.
 *
 * Run: deno test --allow-read --allow-run --allow-env __tests__/claim-fusion-gate.test.ts
 */

import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { AppError } from "../_shared/errors.ts";
import {
  CLAIM_FUSION_APPEAL_MESSAGE,
  CLAIM_FUSION_BLOCKED_CODE,
  type ClaimFusionAuditRow,
  type ClaimFusionPolicy,
  type ClaimFusionSignals,
  type ClaimFusionStore,
  DEFAULT_CLAIM_FUSION_THRESHOLDS,
  runClaimFusionGate,
  scoreClaimFusion,
} from "../_shared/claim-fusion.ts";

// ---------------------------------------------------------------------------
// Corpus: legitimate personas (must ALLOW under enforce)
// ---------------------------------------------------------------------------

interface Persona {
  label: string;
  signals: ClaimFusionSignals;
}

const LEGIT: Persona[] = [
  {
    label: "verified-android-light",
    signals: {
      attestation: "verified",
      claims24h: 2,
      distinctSharers24h: 2,
      accountAgeHours: 500,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "verified-android-moderate",
    signals: {
      attestation: "verified",
      claims24h: 8,
      distinctSharers24h: 5,
      accountAgeHours: 1000,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "verified-android-heavy-plausible",
    signals: {
      attestation: "verified",
      claims24h: 11,
      distinctSharers24h: 7,
      accountAgeHours: 2000,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "web-moderate",
    signals: {
      attestation: "not-declared",
      claims24h: 9,
      distinctSharers24h: 6,
      accountAgeHours: 800,
      priorDenials: 0,
      spamReports30d: 1,
    },
  },
  {
    label: "new-account-quiet",
    signals: {
      attestation: "not-declared",
      claims24h: 4,
      distinctSharers24h: 3,
      accountAgeHours: 5,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "new-account-busy-below-high",
    signals: {
      attestation: "not-declared",
      claims24h: 11,
      distinctSharers24h: 7,
      accountAgeHours: 20,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "verified-with-spam-report",
    signals: {
      attestation: "verified",
      claims24h: 6,
      distinctSharers24h: 4,
      accountAgeHours: 300,
      priorDenials: 0,
      spamReports30d: 1,
    },
  },
  {
    label: "web-retrying-after-appeal",
    signals: {
      attestation: "not-declared",
      claims24h: 5,
      distinctSharers24h: 3,
      accountAgeHours: 400,
      priorDenials: 1,
      spamReports30d: 0,
    },
  },
  {
    label: "verified-two-spam-reports",
    signals: {
      attestation: "verified",
      claims24h: 7,
      distinctSharers24h: 5,
      accountAgeHours: 900,
      priorDenials: 0,
      spamReports30d: 2,
    },
  },
  {
    label: "web-light-old-account",
    signals: {
      attestation: "not-declared",
      claims24h: 1,
      distinctSharers24h: 1,
      accountAgeHours: 8000,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "verified-heavy-high-high",
    signals: {
      attestation: "verified",
      claims24h: 20,
      distinctSharers24h: 10,
      accountAgeHours: 1500,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "web-high-velocity",
    signals: {
      attestation: "not-declared",
      claims24h: 15,
      distinctSharers24h: 9,
      accountAgeHours: 600,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    // Total signal outage: every behavioural read failed. The gate must
    // allow — absence of data is not evidence of abuse.
    label: "signals-unavailable-outage",
    signals: {
      attestation: "not-declared",
      claims24h: null,
      distinctSharers24h: null,
      accountAgeHours: null,
      priorDenials: null,
      spamReports30d: null,
    },
  },
  {
    label: "verified-three-spam-reports",
    signals: {
      attestation: "verified",
      claims24h: 5,
      distinctSharers24h: 3,
      accountAgeHours: 700,
      priorDenials: 0,
      spamReports30d: 3,
    },
  },
];

// ---------------------------------------------------------------------------
// Corpus: spam personas (must BLOCK under enforce)
// ---------------------------------------------------------------------------

const SPAM: Persona[] = [
  {
    label: "emulator-burst-new-account",
    signals: {
      attestation: "failed",
      claims24h: 40,
      distinctSharers24h: 25,
      accountAgeHours: 30,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "failed-verdict-critical-velocity",
    signals: {
      attestation: "failed",
      claims24h: 32,
      distinctSharers24h: 12,
      accountAgeHours: 500,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "failed-high-velocity-new-account",
    signals: {
      attestation: "failed",
      claims24h: 15,
      distinctSharers24h: 9,
      accountAgeHours: 10,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "verified-device-spammy-behaviour",
    signals: {
      attestation: "verified",
      claims24h: 35,
      distinctSharers24h: 22,
      accountAgeHours: 300,
      priorDenials: 2,
      spamReports30d: 5,
    },
  },
  {
    label: "web-critical-velocity-breadth",
    signals: {
      attestation: "not-declared",
      claims24h: 45,
      distinctSharers24h: 30,
      accountAgeHours: 200,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
  {
    label: "web-velocity-denials-reports",
    signals: {
      attestation: "not-declared",
      claims24h: 20,
      distinctSharers24h: 12,
      accountAgeHours: 100,
      priorDenials: 1,
      spamReports30d: 3,
    },
  },
  {
    label: "failed-new-account-burst-reported",
    signals: {
      attestation: "failed",
      claims24h: 13,
      distinctSharers24h: 8,
      accountAgeHours: 1,
      priorDenials: 0,
      spamReports30d: 1,
    },
  },
  {
    label: "verified-critical-velocity-denials",
    signals: {
      attestation: "verified",
      claims24h: 31,
      distinctSharers24h: 21,
      accountAgeHours: 1000,
      priorDenials: 3,
      spamReports30d: 0,
    },
  },
  {
    // Verified device does not redeem critical velocity + breadth: the
    // fusion weights behaviour above the attestation credit.
    label: "verified-critical-critical",
    signals: {
      attestation: "verified",
      claims24h: 30,
      distinctSharers24h: 20,
      accountAgeHours: 5000,
      priorDenials: 0,
      spamReports30d: 0,
    },
  },
];

// ---------------------------------------------------------------------------
// Layer 1: pure scorer corpus + FP/FN measurement
// ---------------------------------------------------------------------------

Deno.test("corpus: legitimate personas are never blocked (FP measurement)", () => {
  const blocked: string[] = [];
  for (const p of LEGIT) {
    const { band, score } = scoreClaimFusion(p.signals);
    if (band === "block") blocked.push(`${p.label} (score ${score})`);
  }
  const fpRate = blocked.length / LEGIT.length;
  console.log(
    `MEASURED FP rate (legit blocked under enforce): ${
      (fpRate * 100).toFixed(2)
    }% (${blocked.length}/${LEGIT.length})`,
  );
  assertEquals(blocked, [], `legitimate personas blocked: ${blocked.join(", ")}`);
});

Deno.test("corpus: spam personas are blocked (FN measurement)", () => {
  const allowed: string[] = [];
  for (const p of SPAM) {
    const { band, score } = scoreClaimFusion(p.signals);
    if (band !== "block") allowed.push(`${p.label} (score ${score}, band ${band})`);
  }
  const fnRate = allowed.length / SPAM.length;
  console.log(
    `MEASURED FN rate (spam allowed under enforce): ${
      (fnRate * 100).toFixed(2)
    }% (${allowed.length}/${SPAM.length})`,
  );
  assertEquals(allowed, [], `spam personas not blocked: ${allowed.join(", ")}`);
});

Deno.test("scorer invariants: single signals never block alone", () => {
  // Attestation failure alone (Play Services glitch on a normal account).
  const failedOnly = scoreClaimFusion({
    attestation: "failed",
    claims24h: 3,
    distinctSharers24h: 2,
    accountAgeHours: 400,
    priorDenials: 0,
    spamReports30d: 0,
  });
  assertEquals(failedOnly.band, "allow");

  // High velocity with a verified device and an old account.
  const verifiedHeavy = scoreClaimFusion({
    attestation: "verified",
    claims24h: 20,
    distinctSharers24h: 10,
    accountAgeHours: 1500,
    priorDenials: 0,
    spamReports30d: 0,
  });
  assertEquals(verifiedHeavy.band, "allow");

  // A new account alone is not spam — every user starts as one.
  const newAccount = scoreClaimFusion({
    attestation: "not-declared",
    claims24h: 5,
    distinctSharers24h: 4,
    accountAgeHours: 2,
    priorDenials: 0,
    spamReports30d: 0,
  });
  assertEquals(newAccount.band, "allow");

  // One prior denial alone (a retrying appellant) does not lock out.
  const retryingAppellant = scoreClaimFusion({
    attestation: "not-declared",
    claims24h: 2,
    distinctSharers24h: 2,
    accountAgeHours: 300,
    priorDenials: 1,
    spamReports30d: 0,
  });
  assertEquals(retryingAppellant.band, "allow");
});

Deno.test("scorer: null signals are neutral", () => {
  const allNull = scoreClaimFusion({
    attestation: "not-declared",
    claims24h: null,
    distinctSharers24h: null,
    accountAgeHours: null,
    priorDenials: null,
    spamReports30d: null,
  });
  assertEquals(allNull.score, 0);
  assertEquals(allNull.band, "allow");
});

// ---------------------------------------------------------------------------
// Layer 2: the gate with a fake store
// ---------------------------------------------------------------------------

const USER = "11111111-1111-4111-8111-111111111111";
const SHARER = "22222222-2222-4222-8222-222222222222";
const POST_ID = 42;
const NOW = 1_797_000_000_000;

type SignalFixture =
  | { kind: "value"; value: number }
  | { kind: "velocity"; value: { count: number; distinctSharers: number } }
  | { kind: "throw" };

interface FakeStoreOpts {
  /** null = policy row missing; "throw" simulates a policy-read outage. */
  mode?: string | null | "throw";
  auditError?: boolean;
  velocity?: SignalFixture;
  ageHours?: SignalFixture;
  spamReports?: SignalFixture;
  denials?: SignalFixture;
}

function policyRow(defaultMode: string): ClaimFusionPolicy {
  return {
    defaultMode,
    ...DEFAULT_CLAIM_FUSION_THRESHOLDS,
  };
}

function fakeStore(opts: FakeStoreOpts = {}) {
  const audits: ClaimFusionAuditRow[] = [];
  const reads = { velocity: 0, age: 0, spam: 0, denials: 0 };

  const store: ClaimFusionStore = {
    async getPolicy() {
      if (opts.mode === "throw") throw new Error("policy store down");
      if (opts.mode === null) return null;
      return policyRow(opts.mode ?? "shadow");
    },
    async recordCheck(row) {
      if (opts.auditError) throw new Error("audit write down");
      audits.push(row);
    },
    async countRecentDenials() {
      reads.denials++;
      // Mirrors the real store: a DB error throws here and collectClaimSignals
      // neutralises it via .catch.
      if (opts.denials?.kind === "throw") throw new Error("denials store down");
      return opts.denials?.kind === "value" ? opts.denials.value : 0;
    },
    async readVelocity() {
      reads.velocity++;
      // Mirrors the real store: query errors are caught and the signal
      // degrades to null (neutral).
      if (opts.velocity?.kind === "throw") return null;
      return opts.velocity?.kind === "velocity"
        ? opts.velocity.value
        : { count: 0, distinctSharers: 0 };
    },
    async readAccountAgeHours() {
      reads.age++;
      if (opts.ageHours?.kind === "throw") return null;
      return opts.ageHours?.kind === "value" ? opts.ageHours.value : 1000;
    },
    async readSpamReports30d() {
      reads.spam++;
      if (opts.spamReports?.kind === "throw") return null;
      return opts.spamReports?.kind === "value" ? opts.spamReports.value : 0;
    },
  };

  return { store, audits, reads };
}

const BLOCKING: FakeStoreOpts["velocity"] = {
  kind: "velocity",
  value: { count: 40, distinctSharers: 25 },
};

Deno.test("gate: mode off passes through without reading signals", async () => {
  const { store, audits, reads } = fakeStore({ mode: "off" });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "failed", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.decision, "pass_through");
  assertEquals(outcome.mode, "off");
  assertEquals(reads.velocity + reads.age + reads.spam + reads.denials, 0);
  assertEquals(audits.length, 1);
  assertEquals(audits[0].decision, "pass_through");
});

Deno.test("gate: shadow measures a blocking attempt as would_deny (no throw)", async () => {
  const { store, audits } = fakeStore({ mode: "shadow", velocity: BLOCKING });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "failed", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.decision, "would_deny");
  assertEquals(outcome.band, "block");
  assertEquals(audits[0].decision, "would_deny");
});

Deno.test("gate: enforce refuses a blocking attempt with the appeal path", async () => {
  const { store, audits } = fakeStore({ mode: "enforce", velocity: BLOCKING });
  const err = await assertRejects(
    () => runClaimFusionGate(USER, POST_ID, SHARER, "failed", { store, now: () => NOW }),
    AppError,
  ) as AppError;
  assertEquals(err.code, CLAIM_FUSION_BLOCKED_CODE);
  assertEquals(err.statusCode, 403);
  // Appeal path preserved: the denial names the remedy, and the appeals API
  // is untouched (action_type 'other' covers claim-block appeals).
  assertStringIncludes(err.message.toLowerCase(), "appeal");
  assertEquals(err.message, CLAIM_FUSION_APPEAL_MESSAGE);
  assertEquals(audits[0].decision, "deny");
  assertEquals(audits[0].mode, "enforce");
});

Deno.test("gate: enforce allows a legitimate attempt and audits it", async () => {
  const { store, audits } = fakeStore({ mode: "enforce" });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "verified", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.decision, "allow");
  assertEquals(audits[0].decision, "allow");
});

Deno.test("gate: policy read failure degrades to shadow, never blocks", async () => {
  const { store, audits } = fakeStore({ mode: "throw", velocity: BLOCKING });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "failed", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.mode, "shadow");
  assertEquals(outcome.decision, "would_deny");
  assertEquals(audits[0].mode, "shadow");
});

Deno.test("gate: missing policy row measures as shadow", async () => {
  const { store } = fakeStore({ mode: null, velocity: BLOCKING });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "failed", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.mode, "shadow");
  assertEquals(outcome.decision, "would_deny");
});

Deno.test("gate: signal outages neutralise — partial data never blocks", async () => {
  // Velocity outage + failed attestation alone: score 6, allow.
  const { store } = fakeStore({
    mode: "enforce",
    velocity: { kind: "throw" },
  });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "failed", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.decision, "allow");
  assertEquals(outcome.score, 6);
});

Deno.test("gate: all-signal outage under enforce allows (no evidence, no block)", async () => {
  const { store } = fakeStore({
    mode: "enforce",
    velocity: { kind: "throw" },
    ageHours: { kind: "throw" },
    spamReports: { kind: "throw" },
    denials: { kind: "throw" },
  });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "not-declared", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.decision, "allow");
  assertEquals(outcome.score, 0);
});

Deno.test("gate: audit write failure never changes the decision", async () => {
  const { store } = fakeStore({ mode: "enforce", auditError: true });
  const outcome = await runClaimFusionGate(USER, POST_ID, SHARER, "verified", {
    store,
    now: () => NOW,
  });
  assertEquals(outcome.decision, "allow");

  const blockingStore = fakeStore({ mode: "enforce", auditError: true, velocity: BLOCKING });
  const err = await assertRejects(
    () =>
      runClaimFusionGate(USER, POST_ID, SHARER, "failed", {
        store: blockingStore.store,
        now: () => NOW,
      }),
    AppError,
  ) as AppError;
  assertEquals(err.code, CLAIM_FUSION_BLOCKED_CODE);
});

Deno.test("gate: the denial message points at the public appeals surface", () => {
  assertStringIncludes(CLAIM_FUSION_APPEAL_MESSAGE, "Settings");
  assertStringIncludes(CLAIM_FUSION_APPEAL_MESSAGE, "appeal");
  assert(CLAIM_FUSION_APPEAL_MESSAGE.length >= 40);
});
