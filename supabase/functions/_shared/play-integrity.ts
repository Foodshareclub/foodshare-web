/**
 * Play Integrity: token decoding + server-side enforcement gate.
 *
 * Decoding half (moved byte-for-byte from api-v1-attestation/lib/android.ts,
 * t_0eb37326): Google OAuth2 service-account exchange + decodeIntegrityToken.
 * The server decodes with its own credentials, so a client can never mint a
 * verdict — this is what makes the verdict attestation, not a claim.
 *
 * Gate half: high-risk actions (signup, claim, report) consult
 * enforcePlayIntegrity; see the Enforcement Gate section below and
 * docs/play-integrity.md for the fail-closed posture.
 *
 * @module _shared/play-integrity
 */

import { AppError } from "./errors.ts";
import { logger } from "./logger.ts";
import { getSupabaseClient } from "./supabase.ts";

// =============================================================================
// Decoded Token Payload
// =============================================================================
//
// Mirrors api-v1-attestation/lib/types.ts PlayIntegrityPayload (the verdict
// unions are structurally identical; the shared module cannot import from a
// service function).

export type PlayIntegrityDeviceVerdict =
  | "MEETS_DEVICE_INTEGRITY"
  | "MEETS_BASIC_INTEGRITY"
  | "MEETS_STRONG_INTEGRITY"
  | "MEETS_VIRTUAL_INTEGRITY";
export type PlayIntegrityAppVerdict =
  | "PLAY_RECOGNIZED"
  | "UNRECOGNIZED_VERSION"
  | "UNEVALUATED";
export type PlayIntegrityAccountVerdict =
  | "LICENSED"
  | "UNLICENSED"
  | "UNEVALUATED";

export interface PlayIntegrityDecodedPayload {
  requestDetails: {
    requestPackageName: string;
    nonce: string;
    timestampMillis: string;
  };
  appIntegrity: {
    appRecognitionVerdict: PlayIntegrityAppVerdict;
    packageName?: string;
    certificateSha256Digest?: string[];
    versionCode?: string;
  };
  deviceIntegrity: {
    deviceRecognitionVerdict: PlayIntegrityDeviceVerdict[];
  };
  accountDetails: {
    appLicensingVerdict: PlayIntegrityAccountVerdict;
  };
}
// =============================================================================
// Google OAuth2 + decodeIntegrityToken (byte-moved from android.ts)
// =============================================================================

const getGoogleCloudProjectId = () => Deno.env.get("GOOGLE_CLOUD_PROJECT_ID") || "";
const getGoogleApplicationCredentials = () => Deno.env.get("GOOGLE_SERVICE_ACCOUNT_KEY") || "";

// Play Integrity API endpoint
const PLAY_INTEGRITY_API_URL = "https://playintegrity.googleapis.com/v1";

// =============================================================================
// Google OAuth2 Token
// =============================================================================

let cachedAccessToken: { token: string; expiresAt: number } | null = null;

async function getGoogleAccessToken(): Promise<string | null> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60000) {
    return cachedAccessToken.token;
  }

  const credentialsJson = getGoogleApplicationCredentials();
  if (!credentialsJson) {
    logger.error("GOOGLE_SERVICE_ACCOUNT_KEY not configured");
    return null;
  }

  try {
    const credentials = JSON.parse(credentialsJson);

    const header = { alg: "RS256", typ: "JWT" };
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: credentials.client_email,
      scope: "https://www.googleapis.com/auth/playintegrity",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    };

    const headerBase64 = btoa(JSON.stringify(header)).replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");
    const payloadBase64 = btoa(JSON.stringify(payload)).replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");

    const signatureInput = `${headerBase64}.${payloadBase64}`;

    const privateKeyPem = credentials.private_key;
    const pemContents = privateKeyPem.replace("-----BEGIN PRIVATE KEY-----", "")
      .replace(
        "-----END PRIVATE KEY-----",
        "",
      ).replace(/\s/g, "");
    const binaryKey = Uint8Array.from(
      atob(pemContents),
      (c) => c.charCodeAt(0),
    );

    const cryptoKey = await crypto.subtle.importKey(
      "pkcs8",
      binaryKey,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );

    const signatureBuffer = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      new TextEncoder().encode(signatureInput),
    );

    const signatureBase64 = btoa(
      String.fromCharCode(...new Uint8Array(signatureBuffer)),
    )
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");

    const jwt = `${signatureInput}.${signatureBase64}`;

    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }),
    });

    if (!tokenResponse.ok) {
      logger.error(
        "Google token exchange failed",
        new Error(await tokenResponse.text()),
      );
      return null;
    }

    const tokenData = await tokenResponse.json();

    cachedAccessToken = {
      token: tokenData.access_token,
      expiresAt: Date.now() + (tokenData.expires_in * 1000),
    };

    return cachedAccessToken.token;
  } catch (error) {
    logger.error(
      "Failed to get Google access token",
      error instanceof Error ? error : new Error(String(error)),
    );
    return null;
  }
}

// =============================================================================
// Play Integrity Token Decoding
// =============================================================================

export async function decodePlayIntegrityToken(
  integrityToken: string,
): Promise<
  { success: boolean; payload?: PlayIntegrityDecodedPayload; error?: string }
> {
  const accessToken = await getGoogleAccessToken();

  if (!accessToken) {
    return { success: false, error: "Failed to authenticate with Google" };
  }

  try {
    const projectId = getGoogleCloudProjectId();
    const response = await fetch(
      `${PLAY_INTEGRITY_API_URL}/${projectId}:decodeIntegrityToken`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ integrityToken }),
      },
    );

    if (!response.ok) {
      const error = await response.text();
      logger.error("Play Integrity API error", new Error(error));
      return { success: false, error: `API error: ${response.status}` };
    }

    const data = await response.json();
    return { success: true, payload: data.tokenPayloadExternal };
  } catch (error) {
    logger.error(
      "Failed to decode integrity token",
      error instanceof Error ? error : new Error(String(error)),
    );
    return { success: false, error: "Token decoding failed" };
  }
}
// =============================================================================
// Enforcement Gate (t_0eb37326)
// =============================================================================
//
// High-risk actions (signup, claim, report) call enforcePlayIntegrity with the
// request headers. The gate fires only on requests that DECLARE the Android
// client (x-client-platform: android) or carry a token header — web and legacy
// clients are untouched until the client wave ships (docs/play-integrity.md
// §Residuals). Declared requests are verified against Google, bound to a
// single-use nonce, and decided by the policy singleton:
//
//   off     — never gate (kill switch).
//   shadow  — verify and audit, but allow (rollout measurement).
//   enforce — fail-closed: every unverifiable declared request is a 403.
//
// Fail-closed everywhere it counts: a policy read failure enforces, a missing
// package configuration fails verification, a decode failure refuses under
// enforce, and a nonce collision (replay race) refuses. Audit writes are
// best-effort and never change a decision.

export type PlayIntegrityAction = "signup" | "claim" | "report";
export type PlayIntegrityMode = "off" | "shadow" | "enforce";
export type PlayIntegrityDecision =
  | "allow"
  | "deny"
  | "would_deny"
  | "pass_through";

export const PLAY_INTEGRITY_TOKEN_HEADER = "x-play-integrity-token";
export const PLAY_INTEGRITY_NONCE_HEADER = "x-play-integrity-nonce";
export const CLIENT_PLATFORM_HEADER = "x-client-platform";

const TOKEN_MIN_LENGTH = 100;
const TOKEN_MAX_AGE_MS = 10 * 60 * 1000;
const TOKEN_FUTURE_SKEW_MS = 60 * 1000;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const ACCEPTED_DEVICE_VERDICTS = [
  "MEETS_DEVICE_INTEGRITY",
  "MEETS_STRONG_INTEGRITY",
];
const DEGRADED_WINDOW_CAP_MS = 24 * 60 * 60 * 1000;
const NONCE_RETENTION_MS = 60 * 60 * 1000;
const DEVICE_VERIFICATION_MESSAGE =
  "Device verification failed. Please update the app and try again.";

export interface PlayIntegrityAuditRow {
  action: PlayIntegrityAction;
  userId: string | null;
  clientPlatform: string | null;
  mode: PlayIntegrityMode;
  decision: PlayIntegrityDecision;
  reason: string;
  deviceVerdicts: string[] | null;
  appVerdict: string | null;
}

export interface PlayIntegrityGateDeps {
  now?: () => number;
  store?: PlayIntegrityStore;
}

export interface PlayIntegrityGateOutcome {
  decision: PlayIntegrityDecision;
  mode: PlayIntegrityMode;
  reason: string;
}

export interface PlayIntegrityEvaluation {
  ok: boolean;
  reason: string;
  deviceVerdicts: string[];
  appVerdict: string;
  accountVerdict: string;
}

// =============================================================================
// Verdict Policy (pure — the enforcement contract, testable without I/O)
// =============================================================================
//
// Stricter than the attestation service's trust scoring on purpose: the gate
// admits only real Play-distributed apps on hardware-backed devices.
// MEETS_BASIC_INTEGRITY (unverified hardware) and MEETS_VIRTUAL_INTEGRITY
// (emulator) are the abuse surface, not healthy devices; healthy devices
// always carry at least MEETS_DEVICE_INTEGRITY, so this costs them nothing.
// Account licensing is recorded but never gates (legitimate users in
// unsupported regions must not be locked out).

export function evaluatePlayIntegrityPayload(
  payload: PlayIntegrityDecodedPayload | null | undefined,
  opts: { expectedPackageName: string; expectedNonce: string; now: number },
): PlayIntegrityEvaluation {
  const deviceVerdicts = payload?.deviceIntegrity?.deviceRecognitionVerdict ?? [];
  const appVerdict = payload?.appIntegrity?.appRecognitionVerdict ?? "";
  const accountVerdict = payload?.accountDetails?.appLicensingVerdict ?? "";
  const fail = (reason: string): PlayIntegrityEvaluation => ({
    ok: false,
    reason,
    deviceVerdicts,
    appVerdict,
    accountVerdict,
  });

  if (!payload?.requestDetails) return fail("payload-missing");
  if (!opts.expectedPackageName) return fail("package-config-missing");
  if (payload.requestDetails.requestPackageName !== opts.expectedPackageName) {
    return fail("package-mismatch");
  }
  if (payload.requestDetails.nonce !== opts.expectedNonce) {
    return fail("nonce-mismatch");
  }
  const timestamp = Number(payload.requestDetails.timestampMillis);
  if (!Number.isSafeInteger(timestamp)) return fail("timestamp-invalid");
  if (opts.now - timestamp > TOKEN_MAX_AGE_MS) return fail("token-expired");
  if (timestamp - opts.now > TOKEN_FUTURE_SKEW_MS) return fail("token-future");
  if (!deviceVerdicts.some((v) => ACCEPTED_DEVICE_VERDICTS.includes(v))) {
    return fail("device-verdict-insufficient");
  }
  if (appVerdict !== "PLAY_RECOGNIZED") return fail("app-verdict-insufficient");
  return { ok: true, reason: "verified", deviceVerdicts, appVerdict, accountVerdict };
}

// =============================================================================
// Store (structural — house pattern cf. FlagRpcClient; the generated
// database types do not carry these service-role-only tables, and regenerating
// them is not required for a gate that only service_role touches)
// =============================================================================

export interface PlayIntegrityStore {
  getPolicy(): Promise<{ defaultMode: string; degradedUntil: string | null } | null>;
  isNonceUsed(nonce: string): Promise<boolean>;
  /** Atomic single-use claim: false means the nonce was already consumed. */
  consumeNonce(nonce: string, action: PlayIntegrityAction): Promise<boolean>;
  recordCheck(row: PlayIntegrityAuditRow): Promise<void>;
}

interface PiMaybeSingle<T> {
  maybeSingle(): PromiseLike<{ data: T | null; error: { message: string } | null }>;
}
interface PiFilterBuilder<T> {
  eq(column: string, value: unknown): PiMaybeSingle<T>;
}
interface PiSelectBuilder<T> {
  select(columns?: string): PiFilterBuilder<T>;
}
interface PiInsertBuilder {
  insert(values: Record<string, unknown>): PromiseLike<{
    error: { message: string; code?: string } | null;
  }>;
}
interface PiDeleteBuilder {
  delete(): {
    lt(column: string, value: unknown): PromiseLike<{ error: { message: string } | null }>;
  };
}
interface PiTableClient {
  from(table: string): PiSelectBuilder<unknown> & PiInsertBuilder & PiDeleteBuilder;
}

function createSupabaseStore(): PlayIntegrityStore {
  const db = getSupabaseClient() as unknown as PiTableClient;

  return {
    async getPolicy() {
      const { data, error } = await db
        .from("security.play_integrity_policy")
        .select("default_mode, degraded_until")
        .eq("id", true)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const row = data as { default_mode: string; degraded_until: string | null } | null;
      if (!row) return null;
      return { defaultMode: row.default_mode, degradedUntil: row.degraded_until };
    },

    async isNonceUsed(nonce) {
      const { data, error } = await db
        .from("security.play_integrity_nonces")
        .select("nonce")
        .eq("nonce", nonce)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data !== null;
    },

    async consumeNonce(nonce, action) {
      const { error } = await db.from("security.play_integrity_nonces").insert({
        nonce,
        action,
        consumed_at: new Date().toISOString(),
      });
      if (error) {
        // Unique violation = a concurrent request already consumed this nonce.
        if (error.code === "23505" || /duplicate key/i.test(error.message)) {
          return false;
        }
        throw new Error(error.message);
      }
      // Lazy prune: consumed nonces older than the retention window are dead
      // weight (the freshness window is 10 minutes; retention is 10x that).
      const cutoff = new Date(Date.now() - NONCE_RETENTION_MS).toISOString();
      void db.from("security.play_integrity_nonces").delete().lt("consumed_at", cutoff)
        .then(() => undefined, () => undefined);
      return true;
    },

    async recordCheck(row) {
      const { error } = await db.from("security.play_integrity_checks").insert({
        action: row.action,
        user_id: row.userId,
        client_platform: row.clientPlatform,
        mode: row.mode,
        decision: row.decision,
        reason: row.reason,
        device_verdicts: row.deviceVerdicts,
        app_verdict: row.appVerdict,
      });
      if (error) throw new Error(error.message);
    },
  };
}

async function audit(
  store: PlayIntegrityStore,
  row: PlayIntegrityAuditRow,
): Promise<void> {
  try {
    await store.recordCheck(row);
  } catch (error) {
    // Audit is observability, not enforcement: a failed write must not change
    // a decision. Log loudly so the gap is visible in ops.
    logger.error(
      "Play Integrity audit write failed (decision stands)",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

// =============================================================================
// The Gate
// =============================================================================

export async function runPlayIntegrityGate(
  headers: Headers,
  action: PlayIntegrityAction,
  userId: string | null,
  deps: PlayIntegrityGateDeps = {},
): Promise<PlayIntegrityGateOutcome> {
  const now = deps.now ? deps.now() : Date.now();
  const token = headers.get(PLAY_INTEGRITY_TOKEN_HEADER);
  const nonce = headers.get(PLAY_INTEGRITY_NONCE_HEADER);
  const platform = headers.get(CLIENT_PLATFORM_HEADER);

  // Not declared: web, legacy clients, and anything that never opted into the
  // attestation surface. No audit (volume), no block (no-friction contract).
  if (platform?.trim().toLowerCase() !== "android" && !token) {
    return { decision: "pass_through", mode: "off", reason: "not-declared" };
  }

  let store: PlayIntegrityStore;
  try {
    store = deps.store ?? createSupabaseStore();
  } catch (error) {
    // Fail-closed: without the store there is no policy, no nonce authority,
    // and no audit — an unverifiable request is refused, and the refusal is
    // logged (nothing can be written to audit anyway).
    logger.error(
      "Play Integrity store unavailable — refusing declared request",
      error instanceof Error ? error : new Error(String(error)),
    );
    throw new AppError(DEVICE_VERIFICATION_MESSAGE, "PLAY_INTEGRITY_FAILED", 403);
  }

  const base = { action, userId, clientPlatform: platform };
  const auditRow = (
    mode: PlayIntegrityMode,
    decision: PlayIntegrityDecision,
    reason: string,
    evaluation?: PlayIntegrityEvaluation,
  ): PlayIntegrityAuditRow => ({
    ...base,
    mode,
    decision,
    reason,
    deviceVerdicts: evaluation?.deviceVerdicts ?? null,
    appVerdict: evaluation?.appVerdict ?? null,
  });

  // Policy resolution — a read failure enforces (fail-closed), never passes.
  let mode: PlayIntegrityMode = "enforce";
  let policyNote = "";
  try {
    const policy = await store.getPolicy();
    if (!policy || !["off", "shadow", "enforce"].includes(policy.defaultMode)) {
      mode = "enforce";
      policyNote = "policy-read-failed";
    } else {
      mode = policy.defaultMode as PlayIntegrityMode;
      if (policy.degradedUntil) {
        const until = Date.parse(policy.degradedUntil);
        if (
          Number.isFinite(until) && until > now &&
          until - now <= DEGRADED_WINDOW_CAP_MS
        ) {
          mode = "shadow";
          policyNote = "degraded-window";
        }
        // A window beyond the 24h cap or already past is a misconfiguration
        // or an expiry: ignored, so enforcement stands (fail-closed).
      }
    }
  } catch (error) {
    mode = "enforce";
    policyNote = "policy-read-failed";
    logger.error(
      "Play Integrity policy read failed — enforcing",
      error instanceof Error ? error : new Error(String(error)),
    );
  }

  const suffixed = (reason: string) => policyNote ? `${reason}:${policyNote}` : reason;

  if (mode === "off") {
    await audit(store, auditRow(mode, "allow", suffixed("mode-off")));
    return { decision: "allow", mode, reason: suffixed("mode-off") };
  }

  const refuse = (reason: string, code: string, evaluation?: PlayIntegrityEvaluation) => {
    void audit(store, auditRow(mode, "deny", suffixed(reason), evaluation));
    throw new AppError(DEVICE_VERIFICATION_MESSAGE, code, 403);
  };
  const wouldDeny = (reason: string, evaluation?: PlayIntegrityEvaluation) => {
    void audit(store, auditRow(mode, "would_deny", suffixed(reason), evaluation));
    return { decision: "allow" as const, mode, reason: suffixed(reason) };
  };

  if (!token) {
    if (mode === "enforce") refuse("token-missing", "PLAY_INTEGRITY_REQUIRED");
    return wouldDeny("token-missing");
  }
  if (token.length < TOKEN_MIN_LENGTH) {
    if (mode === "enforce") refuse("token-too-short", "PLAY_INTEGRITY_FAILED");
    return wouldDeny("token-too-short");
  }
  if (!nonce || !NONCE_PATTERN.test(nonce)) {
    if (mode === "enforce") refuse("nonce-invalid", "PLAY_INTEGRITY_REQUIRED");
    return wouldDeny("nonce-invalid");
  }

  // Replay pre-check: the atomic authority is consumeNonce's unique-PK insert;
  // this avoids spending a Google decode on an obviously-replayed nonce.
  try {
    if (await store.isNonceUsed(nonce)) {
      if (mode === "enforce") refuse("nonce-replay", "PLAY_INTEGRITY_FAILED");
      return wouldDeny("nonce-replay");
    }
  } catch (error) {
    // The nonce store is unreachable: single-use cannot be proven, so under
    // enforce the request is refused (fail-closed). Shadow still measures.
    logger.error(
      "Play Integrity nonce pre-check failed",
      error instanceof Error ? error : new Error(String(error)),
    );
    if (mode === "enforce") refuse("nonce-store-error", "PLAY_INTEGRITY_FAILED");
    return wouldDeny("nonce-store-error");
  }

  const decoded = await decodePlayIntegrityToken(token);
  if (!decoded.success || !decoded.payload) {
    const reason = `decode-failed:${decoded.error ?? "unknown"}`;
    if (mode === "enforce") refuse(reason, "PLAY_INTEGRITY_FAILED");
    return wouldDeny(reason);
  }

  const evaluation = evaluatePlayIntegrityPayload(decoded.payload, {
    expectedPackageName: Deno.env.get("ANDROID_PACKAGE_NAME") ?? "",
    expectedNonce: nonce,
    now,
  });

  if (!evaluation.ok) {
    if (mode === "enforce") refuse(evaluation.reason, "PLAY_INTEGRITY_FAILED", evaluation);
    return wouldDeny(evaluation.reason, evaluation);
  }

  let consumed: boolean;
  try {
    consumed = await store.consumeNonce(nonce, action);
  } catch (error) {
    logger.error(
      "Play Integrity nonce consumption failed",
      error instanceof Error ? error : new Error(String(error)),
    );
    if (mode === "enforce") refuse("nonce-store-error", "PLAY_INTEGRITY_FAILED", evaluation);
    return wouldDeny("nonce-store-error", evaluation);
  }
  if (!consumed) {
    // Lost the race against a concurrent use of the same nonce.
    if (mode === "enforce") refuse("nonce-replay", "PLAY_INTEGRITY_FAILED", evaluation);
    return wouldDeny("nonce-replay", evaluation);
  }

  await audit(store, auditRow(mode, "allow", suffixed("verified"), evaluation));
  return { decision: "allow", mode, reason: suffixed("verified") };
}

/**
 * Production entry point for high-risk action handlers. Throws AppError 403
 * under enforce mode when the request declares the Android client without a
 * verifiable Play Integrity attestation; resolves with the decision otherwise.
 */
export async function enforcePlayIntegrity(
  headers: Headers,
  action: PlayIntegrityAction,
  userId: string | null,
): Promise<PlayIntegrityGateOutcome> {
  return runPlayIntegrityGate(headers, action, userId);
}
