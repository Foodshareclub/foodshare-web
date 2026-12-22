/**
 * Client-side consent store (card t_1d8ea7b9).
 *
 * The ledger of record lives in the backend (`consent_receipts` via
 * `api-v1-consent`); this module owns the browser half:
 *
 * - a stable anonymous visitor id so pre-login consent can be keyed
 *   (the backend accepts `visitorId` when there is no session),
 * - a local mirror of the latest decision so gating is synchronous and
 *   works offline,
 * - withdrawal that stamps the server receipt AND clears the analytics
 *   cookies, so "withdrawal honoured across cookies/analytics" holds for
 *   the whole session, not just the next page load.
 *
 * Every entry point is SSR-safe: no-ops / null defaults when `window`
 * is absent.
 */

const CONSENT_STORAGE_NAME = "fs.consent.v1";
const VISITOR_STORAGE_NAME = "fs.consent.visitor";

/** Event fired on `window` after any local consent change. */
export const CONSENT_CHANGE_EVENT = "foodshare:consent-change";
/** Event the footer "cookie settings" link fires to re-open the banner. */
export const CONSENT_SETTINGS_EVENT = "foodshare:consent-settings";

export interface ConsentState {
  purposes: Record<string, boolean>;
  policyVersion: string;
  receiptId: string | null;
  decidedAt: string;
  withdrawnAt: string | null;
}

function hasWindow(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

let memoryVisitorId: string | null = null;

/**
 * Stable per-browser visitor id. Generated once, persisted in
 * localStorage; the backend schema allows 8..128 chars (uuid = 36).
 */
export function getVisitorId(): string {
  if (!hasWindow()) return "";
  try {
    let id = window.localStorage.getItem(VISITOR_STORAGE_NAME);
    if (!id) {
      id = crypto.randomUUID();
      window.localStorage.setItem(VISITOR_STORAGE_NAME, id);
    }
    return id;
  } catch {
    // Storage degraded (private mode, quota): an in-memory id keeps the
    // session functional; consent simply will not persist across reloads.
    memoryVisitorId ??= crypto.randomUUID();
    return memoryVisitorId;
  }
}

export function getConsentState(): ConsentState | null {
  if (!hasWindow()) return null;
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_NAME);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ConsentState;
    if (!parsed || typeof parsed !== "object" || !parsed.purposes) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveConsentState(state: ConsentState): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.setItem(CONSENT_STORAGE_NAME, JSON.stringify(state));
  } catch {
    // Degraded storage: the in-memory state still gates this session.
  }
  window.dispatchEvent(new CustomEvent(CONSENT_CHANGE_EVENT));
}

/**
 * Synchronous gate for analytics loading. True only when analytics was
 * granted AND no later withdrawal exists.
 */
export function hasAnalyticsConsent(): boolean {
  const state = getConsentState();
  if (!state || state.withdrawnAt) return false;
  return state.purposes.analytics === true;
}

function apiBase(): string {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  return `${url}/functions/v1/api-v1-consent`;
}

async function post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(`${apiBase()}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-client-info": "foodshare-web-consent",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as { success?: boolean; data?: Record<string, unknown> };
    return json && json.success ? (json.data ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * Record a consent decision. Returns the server receipt id, or null when
 * the ledger write failed (the local decision is still kept — the banner
 * must not re-ask on every load, and the pending receipt can be re-sent
 * by a later decision).
 */
export async function recordConsent(purposes: Record<string, boolean>): Promise<string | null> {
  const visitorId = getVisitorId();
  const data = await post("/record", {
    purposes,
    visitorId,
    source: "web",
    policyVersion: "2026-12-22",
  });
  const receiptId = typeof data?.receiptId === "string" ? data.receiptId : null;
  saveConsentState({
    purposes,
    policyVersion: "2026-12-22",
    receiptId,
    decidedAt: new Date().toISOString(),
    withdrawnAt: null,
  });
  return receiptId;
}

/**
 * Withdraw consent: stamp the latest active receipt server-side (audit
 * trail written by the DB trigger), clear analytics cookies, and record
 * the withdrawal locally so gating flips immediately.
 */
export async function withdrawConsent(): Promise<void> {
  const visitorId = getVisitorId();
  await post("/withdraw", { visitorId });
  clearAnalyticsCookies();
  const now = new Date().toISOString();
  const existing = getConsentState();
  saveConsentState({
    purposes: existing?.purposes ?? { essential: true },
    policyVersion: existing?.policyVersion ?? "2026-12-22",
    receiptId: existing?.receiptId ?? null,
    decidedAt: existing?.decidedAt ?? now,
    withdrawnAt: now,
  });
}

/**
 * Delete analytics cookies (GA4 `_ga*`, `_gid`, `_gat*`) for the current
 * host and its parent-domain variants. Best-effort: cookie deletion is
 * bounded by the domain a cookie was set on.
 */
export function clearAnalyticsCookies(): void {
  if (typeof document === "undefined") return;
  const host = window.location.hostname;
  const parts = host.split(".");
  const domains = new Set<string>(["", host]);
  if (parts.length > 1) domains.add(`.${parts.slice(-2).join(".")}`);
  const expires = "Thu, 01 Jan 1970 00:00:00 GMT";
  for (const cookie of document.cookie.split(";")) {
    const name = cookie.split("=")[0]?.trim();
    if (!name) continue;
    if (!/^_ga|^_gid|^_gat/.test(name)) continue;
    for (const domain of domains) {
      document.cookie = `${name}=; expires=${expires}; path=/${domain ? `; domain=${domain}` : ""}`;
    }
  }
}

/** Subscribe to local consent changes; returns an unsubscribe function. */
export function subscribeConsent(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CONSENT_CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CONSENT_CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

/** True when a decision has already been made and not withdrawn. */
export function hasDecided(): boolean {
  const state = getConsentState();
  return state !== null && state.withdrawnAt === null;
}
