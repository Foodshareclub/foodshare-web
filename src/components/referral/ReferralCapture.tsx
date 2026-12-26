"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { captureRefFromUrl, getStoredRef, hasConsumedStoredRef, markStoredRefConsumed } from "@/lib/referral/capture";
import { attributeReferral } from "@/lib/referral/attribute";

/**
 * Mid-session referral landing capture (card t_40ec8d13).
 *
 * On mount: read `?ref` from the URL (persisting it as `fs_ref` and
 * stripping the param — Referer-leak hygiene), or fall back to the stored
 * `fs_ref` for mid-session landings that never pass through the auth
 * callback. Attribution runs only when a session exists (RLS owner-insert);
 * the RPC enforces first-touch-wins, so replays write nothing. A
 * `fs_ref`-sourced code is consumed once per browser session so ordinary
 * page loads stay quiet; URL-sourced landings always attempt.
 *
 * Renders nothing; every path is best-effort.
 */
export function ReferralCapture() {
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const fromUrl = captureRefFromUrl();
        const stored = fromUrl ? null : getStoredRef();
        if (!fromUrl && (!stored || hasConsumedStoredRef(stored))) return;
        const ref = fromUrl ?? stored;
        if (!ref || cancelled) return;
        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user || cancelled) return; // pre-session: nothing to attribute to
        await attributeReferral(supabase, ref, window.location.pathname);
        if (!fromUrl && stored) markStoredRefConsumed(stored);
      } catch {
        // Best-effort instrumentation; never surface to the page.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
