/**
 * Claim-fusion abuse gate: attestation verdict x behaviour signals (t_8b70ac9c).
 *
 * The Play Integrity gate (t_0eb37326) is a per-request binary verdict on the
 * ATTESTATION surface only. Spam does not stop at the attestation boundary:
 * a valid token from a real device, a web client that never declares, or a
 * scripted-but-legitimate-looking account can still run claim spam — mass
 * room creation across listings. This module fuses the attestation outcome
 * with behaviour signals into one scored decision for the claim action:
 *
 *   signals:  attestation verdict (verified / failed / not-declared / mode-off)
 *             + claim velocity (24h), distinct sharers targeted (24h),
 *               account age, prior enforce denials (72h), spam reports (30d)
 *   scoring:  weighted sum -> band allow / review / block (policy thresholds)
 *   policy:   off / shadow / enforce singleton, seed shadow (measure first)
 *
 * Fail posture — a deliberate divergence from the attestation gate, and the
 * reason it is documented:
 *
 *   - Attestation fails CLOSED because the ABSENCE of a verdict is itself the
 *     abuse signal for a declaring client. Here, the absence of DATA is not
 *     evidence of abuse: a signal read failure marks that signal neutral
 *     (null) and the decision proceeds on the remaining affirmative signals.
 *     A block requires affirmative threshold evidence, never an outage.
 *   - A policy READ failure degrades to shadow (measure, never block): a
 *     broken config must not manufacture blocks. The mode itself is still
 *     written to the audit row so shadow volume stays measurable.
 *   - Audit write failure never changes a decision (observability, not
 *     enforcement) — house pattern cf. play-integrity.ts.
 *
 * Appeal path (acceptance): a denial is a 403 CLAIM_FUSION_BLOCKED whose
 * message directs the user to the public appeals surface (api-v1-appeals,
 * action_type 'other'); the appeals API is untouched by this module, and the
 * policy 'off' mode is the operator break-glass that releases everyone at
 * once. See docs/claim-fusion.md.
 *
 * @module _shared/claim-fusion
 */

import { AppError } from "./errors.ts";
import { logger } from "./logger.ts";
import { getSupabaseClient } from "./supabase.ts";

// =============================================================================
// Signals
// =============================================================================

/** Attestation surface, mapped from the Play Integrity gate outcome. */
export type AttestationSignal =
  | "verified" // Play Integrity verdict admitted the request
  | "failed" // declaring client presented an unverifiable token (shadow-mode PI)
  | "not-declared" // web / legacy client: no attestation surface declared
  | "mode-off"; // attestation policy itself is off

export interface ClaimFusionSignals {
  attestation: AttestationSignal;
  /** Rooms created by this user in the last 24h (null = signal unavailable). */
  claims24h: number | null;
  /** Distinct sharers targeted in the last 24h (null = unavailable). */
  distinctSharers24h: number | null;
  /** Account age in hours (null = unavailable). */
  accountAgeHours: number | null;
  /** Prior enforce-mode denials in the repeat window (null = unavailable). */
  priorDenials: number | null;
  /** Spam-classified reports against this user's listings, 30d (null = unavailable). */
  spamReports30d: number | null;
}

export interface ClaimFusionThresholds {
  velocityHigh: number;
  velocityCritical: number;
  sharersHigh: number;
  sharersCritical: number;
  newAccountHours: number;
  repeatDenialHours: number;
  reviewScore: number;
  blockScore: number;
}

export const DEFAULT_CLAIM_FUSION_THRESHOLDS: ClaimFusionThresholds = {
  velocityHigh: 12,
  velocityCritical: 30,
  sharersHigh: 8,
  sharersCritical: 20,
  newAccountHours: 48,
  repeatDenialHours: 72,
  reviewScore: 8,
  blockScore: 12,
};

export type ClaimFusionBand = "allow" | "review" | "block";

export interface ClaimFusionScore {
  score: number;
  band: ClaimFusionBand;
  reasons: string[];
}

// =============================================================================
// Pure Scorer (the enforcement contract, testable without I/O)
// =============================================================================
//
// Weights (docs/claim-fusion.md §Scoring):
//
//   attestation failed            +6   (corroboration required, never alone)
//   attestation verified          -2   (credit; a healthy device costs nothing)
//   velocity >= critical          +8   | >= high +4
//   sharers   >= critical         +6   | >= high +3
//   new account AND velocity high +4   (compound only — a new account alone
//                                       is not spam; every FoodShare user
//                                       starts as one)
//   prior enforce denial          +5   (repeat attempt after a block)
//   spam reports >= 3 (30d)       +3
//
// Bands: score >= blockScore -> block; >= reviewScore -> review; else allow.
// review is shadow-only measurement (would_deny); it never blocks.
//
// Design invariants the corpus tests pin:
//   - attestation failure alone (normal behaviour) -> allow (Play Services
//     glitches and root-detection false positives are real).
//   - high velocity with a verified device -> allow/review, never block.
//   - blocking requires the fusion: a failed attestation corroborated by
//     velocity, or heavy velocity with prior denials.

export function scoreClaimFusion(
  signals: ClaimFusionSignals,
  t: ClaimFusionThresholds = DEFAULT_CLAIM_FUSION_THRESHOLDS,
): ClaimFusionScore {
  let score = 0;
  const reasons: string[] = [];

  if (signals.attestation === "failed") {
    score += 6;
    reasons.push("attestation-failed");
  } else if (signals.attestation === "verified") {
    score -= 2;
    reasons.push("attestation-verified");
  }

  const velocity = signals.claims24h;
  if (velocity !== null) {
    if (velocity >= t.velocityCritical) {
      score += 8;
      reasons.push(`velocity-critical:${velocity}`);
    } else if (velocity >= t.velocityHigh) {
      score += 4;
      reasons.push(`velocity-high:${velocity}`);
    }
  }

  const sharers = signals.distinctSharers24h;
  if (sharers !== null) {
    if (sharers >= t.sharersCritical) {
      score += 6;
      reasons.push(`sharers-critical:${sharers}`);
    } else if (sharers >= t.sharersHigh) {
      score += 3;
      reasons.push(`sharers-high:${sharers}`);
    }
  }

  if (
    signals.accountAgeHours !== null && velocity !== null &&
    signals.accountAgeHours < t.newAccountHours && velocity >= t.velocityHigh
  ) {
    score += 4;
    reasons.push("new-account-high-velocity");
  }

  if (signals.priorDenials !== null && signals.priorDenials >= 1) {
    score += 5;
    reasons.push(`prior-denial:${signals.priorDenials}`);
  }

  if (signals.spamReports30d !== null && signals.spamReports30d >= 3) {
    score += 3;
    reasons.push(`spam-reports:${signals.spamReports30d}`);
  }

  const band: ClaimFusionBand = score >= t.blockScore
    ? "block"
    : score >= t.reviewScore
    ? "review"
    : "allow";
  return { score, band, reasons };
}

// =============================================================================
// Store (structural — house pattern cf. play-integrity.ts: the generated
// database types do not carry these service-role-only tables yet)
// =============================================================================

export interface ClaimFusionPolicy {
  defaultMode: string;
  velocityHigh: number;
  velocityCritical: number;
  sharersHigh: number;
  sharersCritical: number;
  newAccountHours: number;
  repeatDenialHours: number;
  reviewScore: number;
  blockScore: number;
}

export type ClaimFusionMode = "off" | "shadow" | "enforce";
export type ClaimFusionDecision = "allow" | "deny" | "would_deny" | "pass_through";

export interface ClaimFusionAuditRow {
  userId: string | null;
  postId: number | null;
  sharerId: string | null;
  mode: ClaimFusionMode;
  decision: ClaimFusionDecision;
  score: number;
  reasons: string[];
  signals: ClaimFusionSignals;
}

export interface ClaimFusionStore {
  getPolicy(): Promise<ClaimFusionPolicy | null>;
  recordCheck(row: ClaimFusionAuditRow): Promise<void>;
  countRecentDenials(userId: string, sinceIso: string): Promise<number>;
  /** Rooms created by the user since `sinceIso` (null = unavailable). */
  readVelocity(
    userId: string,
    sinceIso: string,
  ): Promise<{ count: number; distinctSharers: number } | null>;
  /** Account age in hours (null = unavailable). */
  readAccountAgeHours(userId: string, nowMs: number): Promise<number | null>;
  /** Spam-classified reports against the user's listings since `sinceIso` (null = unavailable). */
  readSpamReports30d(userId: string, sinceIso: string): Promise<number | null>;
}

// Structural supabase-js surface used below. A filter builder stays awaitable
// (PostgrestFilterBuilder is a thenable), which is what makes the head/count
// and plain-list shapes share one chain type.
interface CfResult {
  data: Record<string, unknown>[] | null;
  count: number | null;
  error: { message: string } | null;
}
interface CfSingleResult {
  data: Record<string, unknown> | null;
  error: { message: string } | null;
}
interface CfFilterBuilder extends PromiseLike<CfResult> {
  eq(column: string, value: unknown): CfFilterBuilder;
  gte(column: string, value: unknown): CfFilterBuilder;
  in(column: string, values: unknown[]): CfFilterBuilder;
  maybeSingle(): PromiseLike<CfSingleResult>;
  limit(n: number): CfFilterBuilder;
}
interface CfTableClient {
  from(table: string): {
    select(columns?: string, options?: { count?: "exact"; head?: boolean }): CfFilterBuilder;
    insert(values: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
  };
}

function createSupabaseStore(): ClaimFusionStore {
  const db = getSupabaseClient() as unknown as CfTableClient;

  return {
    async getPolicy() {
      const { data, error } = await db
        .from("security.claim_fusion_policy")
        .select(
          "default_mode, velocity_high, velocity_critical, sharers_high, sharers_critical, new_account_hours, repeat_denial_hours, review_score, block_score",
        )
        .eq("id", true)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const row = data as Record<string, unknown> | null;
      if (!row) return null;
      return {
        defaultMode: String(row.default_mode),
        velocityHigh: Number(row.velocity_high),
        velocityCritical: Number(row.velocity_critical),
        sharersHigh: Number(row.sharers_high),
        sharersCritical: Number(row.sharers_critical),
        newAccountHours: Number(row.new_account_hours),
        repeatDenialHours: Number(row.repeat_denial_hours),
        reviewScore: Number(row.review_score),
        blockScore: Number(row.block_score),
      };
    },

    async recordCheck(row) {
      const { error } = await db.from("security.claim_fusion_checks").insert({
        user_id: row.userId,
        post_id: row.postId,
        sharer_id: row.sharerId,
        mode: row.mode,
        decision: row.decision,
        score: row.score,
        reasons: row.reasons,
        signals: row.signals,
      });
      if (error) throw new Error(error.message);
    },

    async countRecentDenials(userId, sinceIso) {
      const { count, error } = await db
        .from("security.claim_fusion_checks")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("decision", "deny")
        .gte("created_at", sinceIso);
      if (error) throw new Error(error.message);
      return count ?? 0;
    },

    // Signal reads: best-effort by contract — a failure degrades the signal
    // to null (neutral) and logs; it never throws into the gate.
    async readVelocity(userId, sinceIso) {
      try {
        return await readVelocityQuery(db, userId, sinceIso);
      } catch (error) {
        logger.error(
          "Claim-fusion velocity signal unavailable",
          error instanceof Error ? error : new Error(String(error)),
        );
        return null;
      }
    },

    async readAccountAgeHours(userId, nowMs) {
      try {
        return await readAccountAgeHoursQuery(db, userId, nowMs);
      } catch (error) {
        logger.error(
          "Claim-fusion account-age signal unavailable",
          error instanceof Error ? error : new Error(String(error)),
        );
        return null;
      }
    },

    async readSpamReports30d(userId, sinceIso) {
      try {
        return await readSpamReportsQuery(db, userId, sinceIso);
      } catch (error) {
        logger.error(
          "Claim-fusion spam-reports signal unavailable",
          error instanceof Error ? error : new Error(String(error)),
        );
        return null;
      }
    },
  };
}

// =============================================================================
// Signal Collection
// =============================================================================
//
// Every read is best-effort: a failure marks that signal null (neutral) and
// logs. A block requires affirmative threshold evidence, never an outage.

export interface ClaimFusionSignalDeps {
  now?: number;
  repeatDenialHours?: number;
}

const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
const WINDOW_30D_MS = 30 * 24 * 60 * 60 * 1000;
const ROOMS_FETCH_CAP = 500;
const POSTS_FETCH_CAP = 500;

async function readVelocityQuery(
  db: CfTableClient,
  userId: string,
  sinceIso: string,
): Promise<{ count: number; distinctSharers: number }> {
  const { data, error } = await db
    .from("rooms")
    .select("sharer")
    .eq("requester", userId)
    .gte("created_at", sinceIso)
    .limit(ROOMS_FETCH_CAP);
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const sharers = new Set<string>();
  for (const row of rows) {
    if (typeof row.sharer === "string") sharers.add(row.sharer);
  }
  return { count: rows.length, distinctSharers: sharers.size };
}

async function readAccountAgeHoursQuery(
  db: CfTableClient,
  userId: string,
  now: number,
): Promise<number | null> {
  const { data, error } = await db
    .from("profiles")
    .select("created_time")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const created = typeof data?.created_time === "string" ? Date.parse(data.created_time) : NaN;
  if (!Number.isFinite(created)) return null;
  return Math.max(0, (now - created) / 3_600_000);
}

async function readSpamReportsQuery(
  db: CfTableClient,
  userId: string,
  sinceIso: string,
): Promise<number> {
  const { data: posts, error: postsError } = await db
    .from("posts")
    .select("id")
    .eq("profile_id", userId)
    .limit(POSTS_FETCH_CAP);
  if (postsError) throw new Error(postsError.message);
  const postIds = (posts ?? [])
    .map((p) => p.id)
    .filter((id): id is number => typeof id === "number");
  if (postIds.length === 0) return 0;
  const { count, error } = await db
    .from("post_reports")
    .select("id", { count: "exact", head: true })
    .in("post_id", postIds)
    .eq("reason", "spam")
    .gte("created_at", sinceIso);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * Collect the behaviour signals for one claim attempt. Never throws: every
 * read failure degrades its signal to null (neutral) and logs.
 */
export async function collectClaimSignals(
  userId: string,
  attestation: AttestationSignal,
  store: ClaimFusionStore,
  deps: ClaimFusionSignalDeps = {},
): Promise<ClaimFusionSignals> {
  const now = deps.now ?? Date.now();
  const since24h = new Date(now - WINDOW_24H_MS).toISOString();
  const since30d = new Date(now - WINDOW_30D_MS).toISOString();
  const repeatWindowMs =
    (deps.repeatDenialHours ?? DEFAULT_CLAIM_FUSION_THRESHOLDS.repeatDenialHours) *
    3_600_000;

  const [velocity, age, spamReports, priorDenials] = await Promise.all([
    store.readVelocity(userId, since24h),
    store.readAccountAgeHours(userId, now),
    store.readSpamReports30d(userId, since30d),
    store.countRecentDenials(userId, new Date(now - repeatWindowMs).toISOString()).catch(
      (error: unknown) => {
        logger.error(
          "Claim-fusion prior-denial signal unavailable",
          error instanceof Error ? error : new Error(String(error)),
        );
        return null;
      },
    ),
  ]);

  return {
    attestation,
    claims24h: velocity?.count ?? null,
    distinctSharers24h: velocity?.distinctSharers ?? null,
    accountAgeHours: age,
    priorDenials,
    spamReports30d: spamReports,
  };
}

// =============================================================================
// The Gate
// =============================================================================

export interface ClaimFusionGateDeps {
  now?: () => number;
  store?: ClaimFusionStore;
}

export interface ClaimFusionGateOutcome {
  decision: ClaimFusionDecision;
  mode: ClaimFusionMode;
  score: number;
  band: ClaimFusionBand;
  reasons: string[];
}

export const CLAIM_FUSION_BLOCKED_CODE = "CLAIM_FUSION_BLOCKED";
export const CLAIM_FUSION_APPEAL_MESSAGE =
  "We could not process this claim because of suspicious activity detected on your account. " +
  "If you believe this is a mistake, you can appeal: in the app go to Settings → Help → Appeal " +
  "(or use the appeals form). A human reviews every appeal.";

async function auditQuietly(store: ClaimFusionStore, row: ClaimFusionAuditRow): Promise<void> {
  try {
    await store.recordCheck(row);
  } catch (error) {
    // Audit is observability, not enforcement: a failed write must not change
    // a decision. Log loudly so the gap is visible in ops.
    logger.error(
      "Claim-fusion audit write failed (decision stands)",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

const NEUTRAL_SIGNALS: ClaimFusionSignals = {
  attestation: "not-declared",
  claims24h: null,
  distinctSharers24h: null,
  accountAgeHours: null,
  priorDenials: null,
  spamReports30d: null,
};

/**
 * Score one claim attempt and enforce the policy.
 *
 * - mode off:      allow, audited pass_through (no signals read).
 * - mode shadow:   score + audit; a block-band attempt is would_deny
 *                  (allowed, measured) — this is the FP measurement lane.
 * - mode enforce:  block-band attempts throw 403 CLAIM_FUSION_BLOCKED with
 *                  appeal guidance; review-band attempts are allowed and
 *                  audited (shadow volume for the enforce flip).
 */
export async function runClaimFusionGate(
  userId: string,
  postId: number,
  sharerId: string,
  attestation: AttestationSignal,
  deps: ClaimFusionGateDeps = {},
): Promise<ClaimFusionGateOutcome> {
  const store = deps.store ?? createSupabaseStore();
  const now = deps.now ? deps.now() : Date.now();
  const base = { userId, postId, sharerId };

  // Policy resolution — a read failure degrades to shadow, never to block.
  let policy: ClaimFusionPolicy | null = null;
  try {
    policy = await store.getPolicy();
  } catch (error) {
    logger.error(
      "Claim-fusion policy read failed — degrading to shadow",
      error instanceof Error ? error : new Error(String(error)),
    );
  }

  if (policy && policy.defaultMode === "off") {
    await auditQuietly(store, {
      ...base,
      mode: "off",
      decision: "pass_through",
      score: 0,
      reasons: ["mode-off"],
      signals: { ...NEUTRAL_SIGNALS, attestation },
    });
    return {
      decision: "pass_through",
      mode: "off",
      score: 0,
      band: "allow",
      reasons: ["mode-off"],
    };
  }

  const mode: ClaimFusionMode = policy && ["shadow", "enforce"].includes(policy.defaultMode)
    ? (policy.defaultMode as ClaimFusionMode)
    : "shadow"; // policy missing or invalid: measure, never block.

  const thresholds: ClaimFusionThresholds = policy
    ? {
      velocityHigh: policy.velocityHigh,
      velocityCritical: policy.velocityCritical,
      sharersHigh: policy.sharersHigh,
      sharersCritical: policy.sharersCritical,
      newAccountHours: policy.newAccountHours,
      repeatDenialHours: policy.repeatDenialHours,
      reviewScore: policy.reviewScore,
      blockScore: policy.blockScore,
    }
    : DEFAULT_CLAIM_FUSION_THRESHOLDS;

  const signals = await collectClaimSignals(userId, attestation, store, {
    now,
    repeatDenialHours: thresholds.repeatDenialHours,
  });
  const { score, band, reasons } = scoreClaimFusion(signals, thresholds);

  const decision: ClaimFusionDecision = band === "block"
    ? (mode === "enforce" ? "deny" : "would_deny")
    : "allow";

  await auditQuietly(store, { ...base, mode, decision, score, reasons, signals });

  if (decision === "deny") {
    throw new AppError(CLAIM_FUSION_APPEAL_MESSAGE, CLAIM_FUSION_BLOCKED_CODE, 403);
  }

  return { decision, mode, score, band, reasons };
}

/**
 * Production entry point for the claim handler. Returns the decision; throws
 * AppError 403 CLAIM_FUSION_BLOCKED under enforce when the fused score blocks.
 */
export async function enforceClaimFusion(
  userId: string,
  postId: number,
  sharerId: string,
  attestation: AttestationSignal,
): Promise<ClaimFusionGateOutcome> {
  return runClaimFusionGate(userId, postId, sharerId, attestation);
}
