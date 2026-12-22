import { createHash } from "crypto";

/**
 * Referral loop instrumentation (t_b4ba9978).
 *
 * Attribution model — PII-free by construction:
 * - A referral code is a deterministic, truncated SHA-256 of the inviter's
 *   user id (base36, 12 chars). It is not reversible to the id and carries
 *   no email/name/phone.
 * - Invitee identity in `referral_invite_sent` events is a saltless
 *   SHA-256 prefix (8 hex chars) of the email — enough to dedupe, not to
 *   identify. (Saltless is deliberate: the funnel only needs consistency,
 *   and a stored salt would itself be attribution material.)
 * - Events ride the existing `public.user_events` sink (RLS: owner insert
 *   only). No new table, no new PII column.
 *
 * Experiment-ready: every event carries `variant` (default "default") and
 * `ref_code`, so A/B slices can group by referral cohort without schema
 * changes.
 */

export const REFERRAL_COOKIE = "fs_ref";
export const REFERRAL_COOKIE_MAX_AGE_S = 30 * 24 * 3600;

export const REFERRAL_EVENT_INVITE_SENT = "referral_invite_sent";
export const REFERRAL_EVENT_SIGNUP = "referral_signup";
export const REFERRAL_EVENT_FIRST_CLAIM = "referral_first_claim";

export function referralCodeForUserId(userId: string): string {
  // 12 hex chars from the first 6 bytes of SHA-256 — deterministic,
  // collision-safe at estate scale (48 bits), not invertible to the id,
  // and matches the /^[0-9a-z]{12}$/ validator (no BigInt literals: the
  // project tsconfig targets below ES2020).
  return createHash("sha256").update(userId).digest("hex").slice(0, 12);
}

export function inviteeEmailFingerprint(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 8);
}

/** Validate a candidate ref code (12 base36 chars) — rejects anything else. */
export function isValidRefCode(code: unknown): code is string {
  return typeof code === "string" && /^[0-9a-z]{12}$/.test(code);
}

/**
 * Best-effort funnel event insert. Never throws, never blocks the caller —
 * audit-style instrumentation must not break the write path it observes
 * (same discipline as the ai_policy_audit sink card).
 */
export async function recordReferralEvent(
  supabase: { from: (table: string) => { insert: (row: Record<string, unknown>) => Promise<{ error: unknown }> } },
  userId: string,
  eventType: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    await supabase.from("user_events").insert({
      user_id: userId,
      event_type: eventType,
      event_data: { ...data, variant: (data.variant as string) ?? "default" },
    });
  } catch {
    // Instrumentation is best-effort by contract.
  }
}
