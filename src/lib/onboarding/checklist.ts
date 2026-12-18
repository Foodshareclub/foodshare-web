/**
 * Onboarding checklist — pure logic (no server imports, no I/O).
 *
 * Stage definitions mirror the onboarding-funnel measurement card (t_08666d7e):
 *   S2 profile      — at least one name field set (first_name / nickname / second_name)
 *   S3 location     — at least one user_addresses row with coordinates
 *   S5 first action — at least one post authored by the user
 *
 * A/B assignment is a deterministic pure function of the user id, so any
 * analyst can recompute the control/treatment split without a stored
 * assignment: resolveNudgeVariant(userId) % 2. Keep the hash stable —
 * changing it re-shuffles every member's cohort.
 */

export const ONBOARDING_NUDGE_OPT_OUT_KEY = "onboarding_nudge_opt_out";

export interface ChecklistStageInputs {
  /** Raw profile fields; name counts when any of the three is non-empty after trim. */
  firstName: string | null;
  nickname: string | null;
  secondName: string | null;
  /** Number of user_addresses rows for the user (RLS-scoped to owner). */
  addressCount: number;
  /** Number of posts authored by the user (RLS-scoped). */
  postCount: number;
  /** Current value of profiles.notification_preferences (jsonb). */
  notificationPreferences: Record<string, unknown> | null;
  /** profiles.onboarding_completed. */
  onboardingCompleted: boolean;
}

export interface ChecklistState {
  profileComplete: boolean;
  locationComplete: boolean;
  firstActionComplete: boolean;
  /** True when every stage is complete. */
  allComplete: boolean;
  /** True when the user has opted out of the nudge UI. */
  optedOut: boolean;
  onboardingCompleted: boolean;
}

function isSetName(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Derive checklist stage completion from raw state. Pure: same inputs,
 * same output, no clock, no randomness.
 */
export function deriveChecklistState(inputs: ChecklistStageInputs): ChecklistState {
  const profileComplete = isSetName(inputs.firstName) || isSetName(inputs.nickname) || isSetName(inputs.secondName);
  const locationComplete = inputs.addressCount > 0;
  const firstActionComplete = inputs.postCount > 0;
  const optedOut = inputs.notificationPreferences?.[ONBOARDING_NUDGE_OPT_OUT_KEY] === true;

  return {
    profileComplete,
    locationComplete,
    firstActionComplete,
    allComplete: profileComplete && locationComplete && firstActionComplete,
    optedOut,
    onboardingCompleted: inputs.onboardingCompleted,
  };
}

/**
 * Deterministic A/B variant: 0 = control (no nudge), 1 = treatment (nudge).
 *
 * FNV-1a (32-bit) over the user id — synchronous, dependency-free, and
 * reproducible from user id alone, which is what makes the split auditable
 * without storing an assignment. Do not change the algorithm mid-experiment.
 */
export function resolveNudgeVariant(userId: string): 0 | 1 {
  let hash = 0x811c9dc5;
  for (let i = 0; i < userId.length; i += 1) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Unsigned interpretation of the 32-bit result.
  return (hash >>> 0) % 2 === 0 ? 0 : 1;
}

/**
 * Whether the nudge UI should render for a member: treatment arm, not opted
 * out. Completion does NOT suppress the server-side render decision here —
 * the client component uses allComplete to fire the completion write instead.
 */
export function shouldRenderNudge(state: ChecklistState, variant: 0 | 1): boolean {
  return variant === 1 && !state.optedOut;
}
