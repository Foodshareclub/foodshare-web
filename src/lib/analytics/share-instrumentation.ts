/**
 * Share instrumentation (card t_56ccb0ae, referral plan web lane).
 *
 * Client-side half of the growth loop: channel detection for share surfaces,
 * lazy once-per-user referral code mint, and best-effort share events into
 * `public.user_events` under the analytics-consent gate.
 *
 * Taxonomy is fixed by the decision-complete plan on t_180be432 (comment
 * #5397) — event_type values, required/optional payload keys and the channel
 * enums below are the contract; the growth dashboard (t_ad9d7d80) queries
 * against them.
 *
 * Privacy invariants (plan §5): payloads never carry PII — `target_id` is a
 * content id, `ref` is a random 60-bit code (never email/user-derived), and
 * the inviter identity stays server-side.
 *
 * Every entry point is SSR-safe and best-effort: instrumentation never
 * blocks or fails a share.
 */

import { supabase } from "@/lib/supabase/client";

/** Plan taxonomy: share target kinds. */
export const SHARE_TARGET_TYPES = ["post", "challenge", "listing"] as const;
export type ShareTargetType = (typeof SHARE_TARGET_TYPES)[number];

/** Plan taxonomy: coarse hint emitted with `share_initiated`. */
export const SHARE_CHANNEL_HINTS = ["native", "clipboard", "link", "unknown"] as const;
export type ShareChannelHint = (typeof SHARE_CHANNEL_HINTS)[number];

/** Plan taxonomy: exact channel enum emitted with `share_completed`. */
export const SHARE_CHANNELS = ["native", "clipboard", "twitter", "facebook", "whatsapp", "email", "link"] as const;
export type ShareChannel = (typeof SHARE_CHANNELS)[number];

/** Plan taxonomy: every share row carries `event_data.variant`. */
export const SHARE_EVENT_VARIANT = "default";

/** Share event types owned by this module (landing/signup are t_40ec8d13). */
export const SHARE_EVENT_TYPES = ["share_initiated", "share_completed"] as const;
export type ShareEventType = (typeof SHARE_EVENT_TYPES)[number];

/** The two share surfaces that carry a share target. */
export interface ShareTarget {
  targetType: ShareTargetType;
  targetId: string;
}

/**
 * localStorage key written by the cookie consent banner
 * (`src/lib/consent/consent.ts`, card t_1d8ea7b9 / PR foodshare-web#309).
 *
 * That module is not on main yet, so this reader mirrors its storage shape
 * directly (same key, same `{purposes, withdrawnAt}` gate semantics as its
 * `hasAnalyticsConsent()`). When PR #309 lands, swap this for the shared
 * import — the key and gate are the contract, not the duplication.
 */
const CONSENT_STORAGE_KEY = "***";

/**
 * Analytics-consent gate for share events: true only when a consent state
 * exists, analytics was granted, and no later withdrawal is stamped. SSR
 * (no window/localStorage) and degraded storage both read as no consent.
 */
export function hasAnalyticsConsent(): boolean {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return false;
  }
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      purposes?: Record<string, boolean>;
      withdrawnAt?: string | null;
    };
    if (!parsed || typeof parsed !== "object" || !parsed.purposes) return false;
    if (parsed.withdrawnAt) return false;
    return parsed.purposes.analytics === true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Referral code (lazy mint)
// ---------------------------------------------------------------------------

let cachedReferralCode: string | null = null;
let inflightMint: Promise<string | null> | null = null;

/**
 * Lazily mint (or reuse) the caller's referral code via the parameterless
 * `mint_referral_code()` RPC (storage lane: t_eb4a5a68 — SECURITY DEFINER,
 * caller = auth.uid(), idempotent per user server-side).
 *
 * Memoized for the page session: the first share pays one RPC, later shares
 * resolve instantly. Failures (anonymous caller, RPC error) are NOT cached —
 * the next share retries; anonymous users simply share without a ref.
 */
export function mintReferralCode(): Promise<string | null> {
  if (cachedReferralCode) return Promise.resolve(cachedReferralCode);
  if (inflightMint) return inflightMint;
  const inflight = Promise.resolve(supabase.rpc("mint_referral_code"))
    .then((response: { data?: unknown; error?: unknown }) => {
      const code = typeof response.data === "string" && response.data ? response.data : null;
      if (code) cachedReferralCode = code;
      return code;
    })
    .catch(() => null)
    .then((code) => {
      inflightMint = null;
      return code;
    });
  inflightMint = inflight;
  return inflight;
}

/** Test hook: drop the memoized mint state between cases. */
export function resetShareInstrumentationCache(): void {
  cachedReferralCode = null;
  inflightMint = null;
}

/**
 * Append the referral code to a share URL (`?ref=<code>`, `&ref=` when the
 * URL already carries a query). A null/empty code leaves the URL untouched —
 * sharing without a ref is always valid.
 */
export function withReferralParam(url: string, code: string | null): string {
  if (!code) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}ref=${encodeURIComponent(code)}`;
}

// ---------------------------------------------------------------------------
// Event payloads + emit
// ---------------------------------------------------------------------------

export interface ShareEventDataArgs {
  target: ShareTarget;
  /** Required for `share_initiated`. */
  channelHint?: ShareChannelHint;
  /** Required for `share_completed`. */
  channel?: ShareChannel;
  /** Present only when a referral code was minted. */
  ref?: string | null;
}

/**
 * Build an `event_data` payload per the plan taxonomy. `variant` is always
 * present (default `"default"`); `ref` is present only when a code exists;
 * exactly one of `channel_hint`/`channel` is set, matching the event type.
 */
export function buildShareEventData(args: ShareEventDataArgs): Record<string, unknown> {
  const { target, channelHint, channel, ref } = args;
  const data: Record<string, unknown> = {
    target_type: target.targetType,
    target_id: target.targetId,
    variant: SHARE_EVENT_VARIANT,
  };
  if (channelHint) data.channel_hint = channelHint;
  if (channel) data.channel = channel;
  if (ref) data.ref = ref;
  return data;
}

/**
 * Emit one share event into `public.user_events` — best-effort by contract:
 * consent-gated, session-gated (RLS is owner-insert), and every failure
 * (no consent, no session, insert error) is swallowed so instrumentation can
 * never block or break the share path. Returns whether the row was written
 * (tests assert on this; production callers fire-and-forget).
 */
export async function emitShareEvent(eventType: ShareEventType, eventData: Record<string, unknown>): Promise<boolean> {
  try {
    if (!hasAnalyticsConsent()) return false;
    const { data } = await supabase.auth.getSession();
    const userId = data?.session?.user?.id;
    if (!userId) return false;
    const { error } = await supabase
      .from("user_events")
      .insert({ user_id: userId, event_type: eventType, event_data: eventData });
    return !error;
  } catch {
    return false;
  }
}

/** Fire-and-forget `share_initiated` for a surface with a share target. */
export function trackShareInitiated(
  target: ShareTarget | null,
  channelHint: ShareChannelHint,
  ref?: string | null,
): void {
  if (!target) return;
  void emitShareEvent("share_initiated", buildShareEventData({ target, channelHint, ref }));
}

/** Fire-and-forget `share_completed` for a surface with a share target. */
export function trackShareCompleted(target: ShareTarget | null, channel: ShareChannel, ref?: string | null): void {
  if (!target) return;
  void emitShareEvent("share_completed", buildShareEventData({ target, channel, ref }));
}
