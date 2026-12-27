/**
 * Referral attribution — isomorphic (server auth callback + browser client).
 * Card t_40ec8d13; plan decision record on t_180be432; storage root
 * t_eb4a5a68 (migration 20270106000000: referral_codes +
 * referral_attributions, owner-read RLS, RPC-only writes).
 *
 * Rules encoded here (skill foodshare-web-instrumentation):
 * - Call only where a session exists (RLS owner-insert on user_events /
 *   referral_attributions). Callers gate this; the module itself never
 *   checks auth and never throws.
 * - First-touch-wins forever: attribute_referral() is UNIQUE on
 *   invitee_id with ON CONFLICT DO NOTHING and returns false on replay /
 *   revoked / invalid codes. No last-touch overwrite, no re-attribution.
 * - referral_signup is written exactly once per attributed invitee — only
 *   when the RPC reports the first attribution (true).
 * - referral_landing is append-only on every valid landing; the dashboard
 *   dedupes at query level (distinct user/day).
 * - PII-free by construction: the inviter is referenced by a 12-hex
 *   sha256 prefix, never by raw id; payloads carry no emails.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const REFERRAL_VARIANT = "default";

/** 12-hex sha256 prefix of an identifier (dedupe-able, not identifying). */
export async function sha256hex12(id: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(buf).slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface AttributionOutcome {
  /** attribute_referral returned true — first attribution for this invitee. */
  attributed: boolean;
  /** referral_signup event written (only possible when attributed). */
  signupWritten: boolean;
  /** referral_landing event written (only for valid, attributed-or-replay codes). */
  landingWritten: boolean;
}

const NOTHING: AttributionOutcome = { attributed: false, signupWritten: false, landingWritten: false };

/**
 * Attempt attribution for `ref` and write the funnel events. Best-effort:
 * every step is guarded and the function never throws — instrumentation
 * must never block or fail the path it observes (auth redirect, page load).
 *
 * `landingRoute` must be path-only (query stripped) by caller convention.
 */
export async function attributeReferral(
  supabase: SupabaseClient,
  ref: string,
  landingRoute: string,
): Promise<AttributionOutcome> {
  if (!ref || !landingRoute) return NOTHING;
  try {
    const { data: attributed, error: rpcError } = await supabase.rpc("attribute_referral", {
      p_code: ref,
    });
    if (rpcError || attributed !== true) {
      // Invalid / revoked / replay (first-touch-wins): nothing is written.
      return NOTHING;
    }

    // First attribution for this invitee — read the row back (owner-read
    // RLS) to derive the PII-free inviter reference, then write signup.
    let signupWritten = false;
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const inviteeId = user?.id;
      if (inviteeId) {
        const { data: row } = await supabase
          .from("referral_attributions")
          .select("inviter_id")
          .eq("invitee_id", inviteeId)
          .maybeSingle();
        const inviterId = row?.inviter_id;
        if (typeof inviterId === "string" && inviterId.length > 0) {
          const inviterRef = await sha256hex12(inviterId);
          const { error: signupError } = await supabase.from("user_events").insert({
            user_id: inviteeId,
            event_type: "referral_signup",
            event_data: { ref, inviter_ref: inviterRef, variant: REFERRAL_VARIANT },
          });
          signupWritten = !signupError;
        }
      }
    } catch {
      // Signup event is best-effort; the attribution row already stands.
    }

    // Landing event on every valid landing (append-only; query-level dedup).
    let landingWritten = false;
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user?.id) {
        const { error: landingError } = await supabase.from("user_events").insert({
          user_id: user.id,
          event_type: "referral_landing",
          event_data: { ref, landing_route: landingRoute, variant: REFERRAL_VARIANT },
        });
        landingWritten = !landingError;
      }
    } catch {
      // Landing event is best-effort.
    }

    return { attributed: true, signupWritten, landingWritten };
  } catch {
    return NOTHING;
  }
}
