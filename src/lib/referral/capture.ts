/**
 * Referral landing capture — client-side helpers (card t_40ec8d13).
 *
 * Reads `?ref=<code>` from the address bar, persists it under `fs_ref` in
 * sessionStorage (survives the OAuth redirect so mid-session landings can
 * still attribute), and strips `?ref` from the URL immediately after the
 * read (Referer-leak hygiene). Every operation is best-effort: private-mode
 * or storage-blocked browsers degrade to a no-op and never throw into the
 * page. Attribution precedence (first-touch-wins) is enforced server-side
 * by attribute_referral(); nothing here re-attributes.
 */

const FS_REF_KEY = "fs_ref";
const FS_REF_CONSUMED_KEY = "***";

/**
 * Read `?ref` from the current URL, persist it as `fs_ref`, and strip it
 * from the address bar. Returns the code when one was present.
 */
export function captureRefFromUrl(): string | null {
  try {
    const url = new URL(window.location.href);
    const ref = url.searchParams.get("ref");
    if (!ref) return null;
    try {
      sessionStorage.setItem(FS_REF_KEY, ref);
    } catch {
      // Storage blocked (private mode) — the URL read still returns the code.
    }
    url.searchParams.delete("ref");
    const qs = url.searchParams.toString();
    window.history.replaceState(null, "", url.pathname + (qs ? `?${qs}` : "") + url.hash);
    return ref;
  } catch {
    return null;
  }
}

/** The persisted landing code, if any (mid-session fallback source). */
export function getStoredRef(): string | null {
  try {
    return sessionStorage.getItem(FS_REF_KEY);
  } catch {
    return null;
  }
}

/** True when the stored code was already attributed on an earlier load. */
export function hasConsumedStoredRef(ref: string): boolean {
  try {
    return sessionStorage.getItem(FS_REF_CONSUMED_KEY) === ref;
  } catch {
    return false;
  }
}

/** Mark the stored code as attributed so later page loads stay quiet. */
export function markStoredRefConsumed(ref: string): void {
  try {
    sessionStorage.setItem(FS_REF_CONSUMED_KEY, ref);
  } catch {
    // Storage blocked — worst case a landing event repeats; the dashboard
    // dedupes at query level (distinct user/day) per the plan.
  }
}
