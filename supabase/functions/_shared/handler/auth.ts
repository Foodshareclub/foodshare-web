/**
 * Request Authentication
 *
 * Supabase Auth user resolution for edge handlers.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Result of an authentication attempt.
 *
 * `invalid` means the verifier actively rejected the token, so the caller can
 * safely continue as the anon role. `unavailable` means the verifier could not
 * answer (network failure, throttling or a 5xx); it is not proof that the
 * token is bad, so the caller must keep the bearer-scoped client.
 */
export type AuthResult =
  | { status: "authenticated"; userId: string }
  | { status: "invalid" }
  | { status: "unavailable" };

/** Backward-compatible alias for callers that still use this name. */
export type OptionalAuthResult = AuthResult;

type AuthFailure = {
  name?: string;
  status?: number;
  code?: string;
};

// Codes that mean GoTrue reached a decision about this token, not that it
// failed to answer. Supabase uses `bad_jwt` for both malformed and expired
// JWTs; the others cover missing or revoked sessions.
const DEFINITIVE_REJECTION_CODES = new Set([
  "bad_jwt",
  "invalid_claim",
  "invalid_grant",
  "invalid_token",
  "no_authorization",
  "refresh_token_not_found",
  "session_not_found",
  "token_expired",
  "user_not_found",
]);

function isDefinitiveRejection(error: AuthFailure): boolean {
  // No bearer is a client error. Some GoTrue versions return this as a 400
  // with no code, which must not be mistaken for an unavailable verifier.
  if (error.name === "AuthSessionMissingError") return true;

  const status = error.status;
  // Throttling and 5xx responses are verifier failures, even when a proxy
  // or an odd upstream response attaches a rejection-looking code.
  if (status === 429) return false;
  if (status !== undefined && status >= 500) return false;
  // 401 is the verifier's clear "this bearer is not valid". A 400 or 403
  // can come from a proxy or WAF, so require a known rejection code there.
  if (status === 401) return true;
  if (status === 400 || status === 403) {
    return error.code !== undefined && DEFINITIVE_REJECTION_CODES.has(error.code);
  }
  return error.code !== undefined && DEFINITIVE_REJECTION_CODES.has(error.code);
}

/**
 * Resolve a bearer without conflating a bad token with an auth outage. A
 * temporary GoTrue failure keeps the caller's bearer client so a valid user's
 * RLS-scoped data is not silently downgraded to the anon role. Required-auth
 * callers must map `unavailable` to a retryable 503, never a 401.
 *
 * deno-lint-ignore no-explicit-any
 */
export async function resolveAuthentication(
  supabase: SupabaseClient<any, any, any>,
): Promise<AuthResult> {
  try {
    const { data: { user }, error } = await supabase.auth.getUser();

    if (user && !error) {
      return { status: "authenticated", userId: user.id };
    }
    if (error && isDefinitiveRejection(error)) {
      return { status: "invalid" };
    }
    // A null user with no error is a token that resolves to nobody.
    if (!error) {
      return { status: "invalid" };
    }
    return { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

/** Resolve an optional bearer for a public route. */
export const authenticateOptionalRequest = resolveAuthentication;

/**
 * Backward-compatible user-id resolver.
 *
 * This helper cannot distinguish a rejected token from an Auth outage. Use
 * `resolveAuthentication` on required routes so `unavailable` becomes a
 * retryable 503 instead of a misleading 401.
 *
 * deno-lint-ignore no-explicit-any
 */
export async function authenticateRequest(
  supabase: SupabaseClient<any, any, any>,
): Promise<string | null> {
  const result = await resolveAuthentication(supabase);
  return result.status === "authenticated" ? result.userId : null;
}
