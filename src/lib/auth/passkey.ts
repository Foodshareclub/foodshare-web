/**
 * Passkey (WebAuthn) login — conditional UI driver.
 *
 * Two-step ceremony driven by this module instead of the one-shot
 * `auth.signInWithPasskey()` wrapper, because the wrapper does not expose
 * `mediation`: conditional UI needs `navigator.credentials.get()` to run with
 * `mediation: "conditional"` so the OS passkey prompt appears on page load,
 * with no username entry and no click. The server half is GoTrue's
 * `/passkeys/authentication/{options,verify}` endpoints (GoTrue >= 2.189.0,
 * `GOTRUE_PASSKEY_ENABLED=true`).
 *
 * Capability-gated by design: on a GoTrue that predates the passkey routes
 * (production was pinned at v2.186.0 when this landed — a live probe of
 * `POST /auth/v1/passkeys/authentication/options` answered 404), the probe
 * fails, the affordances stay hidden, and the password form is untouched.
 *
 * Security notes:
 * - The RP ID, origin binding and user-verification policy are SERVER-side
 *   decisions (GoTrue `WebAuthn` config); this module never sets `rpId`, so a
 *   credential minted for another origin can never be replayed here.
 * - The challenge is server-issued, single-use and short-lived; a dismissed
 *   prompt costs nothing beyond one expired challenge row.
 * - Nothing in this module logs credential material, challenge values, or
 *   user identity — only booleans and error codes.
 */

import { createLogger } from "@/lib/logger";
import { supabase } from "@/lib/supabase/client";

const logger = createLogger("PasskeyLogin");

// ============================================================================
// Types
// ============================================================================

/** `"conditional"` = OS prompt on page load, no interaction; `"required"` = explicit prompt on user action. */
export type PasskeyMediation = "conditional" | "required";

/**
 * `dismissed` and `cancelled` are silent outcomes — the reader closed the OS
 * prompt or navigated away. Only `server-error` is surfaced, and only from an
 * explicit button press (never from the automatic conditional prompt).
 */
export type PasskeyLoginOutcome =
  | { success: true }
  | {
      success: false;
      reason: "dismissed" | "unsupported" | "cancelled" | "server-error";
    };

/** Shape of GoTrue's `PasskeyAuthenticationOptionsResponse.options` (base64url strings on the wire). */
type ServerRequestOptions = {
  challenge: string;
  rpId?: string;
  timeout?: number;
  userVerification?: string;
  allowCredentials?: Array<{
    id: string;
    type?: string;
    transports?: string[];
  }>;
};

// ============================================================================
// base64url helpers
// ============================================================================

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/=+$/, "") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ============================================================================
// Wire <-> API conversion
// ============================================================================

/**
 * Convert the server's JSON request options into the browser API shape.
 * Mirrors auth-js' internal `deserializeCredentialRequestOptions` (not
 * exported from the package); the discoverable flow sends an empty or absent
 * `allowCredentials`, which is what makes the prompt work without a username.
 */
export function deserializeRequestOptions(options: ServerRequestOptions): PublicKeyCredentialRequestOptions {
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64UrlToBytes(options.challenge),
  };
  if (options.rpId) publicKey.rpId = options.rpId;
  if (options.timeout !== undefined) publicKey.timeout = options.timeout;
  if (options.userVerification) {
    publicKey.userVerification = options.userVerification as PublicKeyCredentialRequestOptions["userVerification"];
  }
  if (options.allowCredentials && options.allowCredentials.length > 0) {
    publicKey.allowCredentials = options.allowCredentials.map((descriptor) => ({
      type: "public-key" as const,
      id: base64UrlToBytes(descriptor.id),
      ...(descriptor.transports
        ? { transports: descriptor.transports as PublicKeyCredentialDescriptor["transports"] }
        : {}),
    }));
  }
  return publicKey;
}

/** Serialize a WebAuthn assertion into the JSON body GoTrue's verify endpoint expects. */
export function serializeAssertion(credential: PublicKeyCredential): Record<string, unknown> {
  const assertion = credential.response as AuthenticatorAssertionResponse;
  const serialized: Record<string, unknown> = {
    id: credential.id,
    rawId: bytesToBase64Url(credential.rawId),
    type: "public-key",
    response: {
      clientDataJSON: bytesToBase64Url(assertion.clientDataJSON),
      authenticatorData: bytesToBase64Url(assertion.authenticatorData),
      signature: bytesToBase64Url(assertion.signature),
    },
    clientExtensionResults:
      typeof credential.getClientExtensionResults === "function" ? credential.getClientExtensionResults() : {},
  };
  // userHandle is absent on some platforms (and on the discoverable flow the
  // server does not need it) — omit rather than send null.
  if (assertion.userHandle) {
    (serialized.response as Record<string, unknown>).userHandle = bytesToBase64Url(assertion.userHandle);
  }
  return serialized;
}

// ============================================================================
// Capability detection
// ============================================================================

export function browserSupportsWebAuthn(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    !!navigator.credentials &&
    typeof navigator.credentials.get === "function"
  );
}

/**
 * Whether this browser offers conditional mediation (the automatic,
 * interaction-free prompt). Chromium exposes the detection function; Safari
 * and Firefox do not support conditional UI at all, so they get the button
 * fallback only.
 */
export async function supportsConditionalMediation(): Promise<boolean> {
  if (!browserSupportsWebAuthn()) return false;
  const credentials = navigator.credentials as unknown as {
    isConditionalMediationAvailable?: () => Promise<boolean>;
  };
  if (typeof credentials.isConditionalMediationAvailable !== "function") return false;
  try {
    return await credentials.isConditionalMediationAvailable();
  } catch {
    return false;
  }
}

/**
 * Whether the auth server can run a passkey ceremony at all.
 *
 * One `startAuthentication()` call answers it: a 404 (GoTrue predates the
 * passkey routes), any server error, or a throw all mean "not available" —
 * the caller then hides every passkey affordance and logs nothing user-facing.
 * The challenge it issues is unused and expires server-side; it is never
 * completed, so it grants nothing.
 */
export async function probePasskeyLoginAvailable(): Promise<boolean> {
  if (!browserSupportsWebAuthn()) return false;
  try {
    const { error } = await supabase.auth.passkey.startAuthentication();
    return !error;
  } catch {
    return false;
  }
}

// ============================================================================
// Ceremony
// ============================================================================

/**
 * Run one passkey sign-in ceremony: fetch the challenge, prompt via
 * `navigator.credentials.get()`, verify server-side. Returns a silent
 * outcome for dismissal/abort so the caller can keep the password form as
 * the only visible path.
 */
export async function runPasskeyLogin(options: {
  mediation: PasskeyMediation;
  signal?: AbortSignal;
}): Promise<PasskeyLoginOutcome> {
  if (!browserSupportsWebAuthn()) return { success: false, reason: "unsupported" };

  // 1. Server-issued challenge.
  let challengeId: string;
  let requestOptions: PublicKeyCredentialRequestOptions;
  try {
    const { data, error } = await supabase.auth.passkey.startAuthentication();
    if (error || !data) {
      logger.warn("Passkey options request failed", { reason: "server-error" });
      return { success: false, reason: "server-error" };
    }
    challengeId = data.challenge_id;
    requestOptions = deserializeRequestOptions(data.options as unknown as ServerRequestOptions);
  } catch {
    logger.warn("Passkey options request threw", { reason: "server-error" });
    return { success: false, reason: "server-error" };
  }

  // 2. OS prompt. Dismissal (NotAllowedError) is a normal outcome, not a
  // failure — the reader chose the password form instead.
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: requestOptions,
      mediation: options.mediation,
      ...(options.signal ? { signal: options.signal } : {}),
    })) as PublicKeyCredential | null;
  } catch {
    if (options.signal?.aborted) {
      return { success: false, reason: "cancelled" };
    }
    return { success: false, reason: "dismissed" };
  }
  if (!credential || !credential.response) {
    return { success: false, reason: "dismissed" };
  }

  // 3. Server-side verification mints the session.
  try {
    const { data, error } = await supabase.auth.passkey.verifyAuthentication({
      challengeId,
      credential: serializeAssertion(credential) as never,
    });
    if (error || !data?.session) {
      logger.warn("Passkey verification failed", {
        reason: "server-error",
        hasSession: !!data?.session,
      });
      return { success: false, reason: "server-error" };
    }
    // Booleans and codes only — never the credential, the challenge, or who signed in.
    logger.info("Passkey sign-in succeeded", { hasSession: true });
    return { success: true };
  } catch {
    logger.warn("Passkey verification threw", { reason: "server-error" });
    return { success: false, reason: "server-error" };
  }
}
