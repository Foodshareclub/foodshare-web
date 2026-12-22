import { REFERRAL_EVENT_FIRST_CLAIM, REFERRAL_EVENT_INVITE_SENT, REFERRAL_EVENT_SIGNUP } from "./referral";

/**
 * Referral funnel aggregation (t_b4ba9978).
 *
 * Pure summary over `user_events` referral rows plus the canonical
 * arranged-share records. Kept DB-free so the funnel math is unit-testable
 * and the data layer stays a thin fetch-and-summarize shell.
 *
 * PII-free by construction: the summary carries counts, referral codes
 * (already hash-prefixes of the inviter id) and variant labels — never user
 * ids, emails, or fingerprints.
 *
 * Counting rules:
 * - Invites count events (one per invitee send).
 * - Signups and claims count DISTINCT users — the auth callback re-emits
 *   `referral_signup` on every login while the 30d `fs_ref` cookie lives, so
 *   per-event counts would inflate the funnel.
 * - First claim has two sources, unioned so the funnel survives the app-side
 *   emission landing later: a `referral_first_claim` event, and an arranged
 *   share in `posts` (`post_arranged_to` = referred user) — the canonical
 *   claim record today, since claims happen app-side via `arrange_post` with
 *   no web write path.
 */

export interface ReferralFunnelEventRow {
  user_id: string;
  event_type: string;
  event_data: { ref_code?: string; variant?: string } | null;
  created_at: string;
}

export interface ReferralFunnelStep {
  step: string;
  count: number;
  dropoff: number;
}

export interface ReferralFunnelSlice {
  /** Referral code (inviter hash) or variant label; never PII. */
  key: string;
  invites: number;
  signups: number;
  claims: number;
}

export interface ReferralFunnelSummary {
  windowDays: number;
  invitesSent: number;
  signups: number;
  firstClaims: number;
  steps: ReferralFunnelStep[];
  byRefCode: ReferralFunnelSlice[];
  byVariant: ReferralFunnelSlice[];
}

const DEFAULT_VARIANT = "default";
const UNKNOWN_KEY = "unknown";

function dropoffFrom(previous: number, current: number): number {
  return previous > 0 ? 1 - current / previous : 0;
}

type Tally = Map<string, ReferralFunnelSlice>;

function sliceFor(map: Tally, key: string): ReferralFunnelSlice {
  let slice = map.get(key);
  if (!slice) {
    slice = { key, invites: 0, signups: 0, claims: 0 };
    map.set(key, slice);
  }
  return slice;
}

/**
 * Summarize the invite → signup → first-claim funnel.
 *
 * @param events referral rows from `user_events` within the window
 * @param arrangedClaimerIds referred-cohort users with at least one arranged
 *   share — the canonical first-claim source until the app-side
 *   `referral_first_claim` emission ships
 */
export function summarizeReferralFunnel(
  events: ReferralFunnelEventRow[],
  arrangedClaimerIds: ReadonlySet<string>,
  windowDays: number,
): ReferralFunnelSummary {
  const inviteEvents = events.filter((e) => e.event_type === REFERRAL_EVENT_INVITE_SENT);
  const signupEvents = events.filter((e) => e.event_type === REFERRAL_EVENT_SIGNUP);
  const claimEvents = events.filter((e) => e.event_type === REFERRAL_EVENT_FIRST_CLAIM);

  // First signup event per user = the attribution row for that user (a user
  // can re-emit signup on repeat logins; the earliest carries the landing).
  const firstSignupByUser = new Map<string, ReferralFunnelEventRow>();
  for (const e of signupEvents) {
    const existing = firstSignupByUser.get(e.user_id);
    if (!existing || e.created_at < existing.created_at) firstSignupByUser.set(e.user_id, e);
  }
  const signupUserIds = new Set(firstSignupByUser.keys());

  // Distinct claiming users: first-claim event users, unioned with referred
  // users who have an arranged share.
  const claimUserIds = new Set<string>(claimEvents.map((e) => e.user_id));
  for (const id of arrangedClaimerIds) {
    if (signupUserIds.has(id)) claimUserIds.add(id);
  }

  const invitesSent = inviteEvents.length;
  const signups = signupUserIds.size;
  const firstClaims = claimUserIds.size;

  const steps: ReferralFunnelStep[] = [
    { step: "Invited", count: invitesSent, dropoff: 0 },
    { step: "Signed up", count: signups, dropoff: dropoffFrom(invitesSent, signups) },
    { step: "First claim", count: firstClaims, dropoff: dropoffFrom(signups, firstClaims) },
  ];

  // Per-slice tallies (distinct users for signups/claims). Attribution for a
  // claim without a first_claim event falls back to the user's signup row.
  const refCodeTally: Tally = new Map();
  const variantTally: Tally = new Map();

  for (const e of inviteEvents) {
    sliceFor(refCodeTally, e.event_data?.ref_code ?? UNKNOWN_KEY).invites += 1;
    sliceFor(variantTally, e.event_data?.variant ?? DEFAULT_VARIANT).invites += 1;
  }
  for (const e of firstSignupByUser.values()) {
    sliceFor(refCodeTally, e.event_data?.ref_code ?? UNKNOWN_KEY).signups += 1;
    sliceFor(variantTally, e.event_data?.variant ?? DEFAULT_VARIANT).signups += 1;
  }
  const firstClaimByUser = new Map<string, ReferralFunnelEventRow>();
  for (const e of claimEvents) {
    const existing = firstClaimByUser.get(e.user_id);
    if (!existing || e.created_at < existing.created_at) firstClaimByUser.set(e.user_id, e);
  }
  for (const id of claimUserIds) {
    const attribution = firstClaimByUser.get(id) ?? firstSignupByUser.get(id);
    sliceFor(refCodeTally, attribution?.event_data?.ref_code ?? UNKNOWN_KEY).claims += 1;
    sliceFor(variantTally, attribution?.event_data?.variant ?? DEFAULT_VARIANT).claims += 1;
  }

  const byTotal = (a: ReferralFunnelSlice, b: ReferralFunnelSlice) =>
    b.invites + b.signups + b.claims - (a.invites + a.signups + a.claims);
  const byRefCode = [...refCodeTally.values()].sort(byTotal);
  const byVariant = [...variantTally.values()].sort((a, b) => a.key.localeCompare(b.key));

  return { windowDays, invitesSent, signups, firstClaims, steps, byRefCode, byVariant };
}
