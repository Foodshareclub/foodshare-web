/**
 * Sentry webhook signature verification.
 *
 * Sentry signs each delivery with HMAC-SHA256 over the exact request body
 * bytes, keyed with the integration's Client Secret, and sends the lowercase
 * hex digest in the `Sentry-Hook-Signature` header — a bare digest with no
 * prefix and no `t=`/`v=` parts. Verification therefore runs over the raw
 * captured body (`ctx.rawBody`), never over a re-serialization of the parsed
 * body, and refuses when the raw bytes were not captured.
 *
 * Secret handling follows the house rule for webhook endpoints in this repo:
 * fail open only in development, fail closed everywhere else (cf.
 * api-v1-tailscale-webhook/lib/webhook-verification.ts).
 */
import { isDevelopment } from "../../../_shared/utils.ts";
import { verifyHmacSignature } from "../../../_shared/webhook-security.ts";

export interface SentryVerificationInput {
  /** Exact request bytes (`ctx.rawBody`); undefined when capture was off. */
  rawBody?: string;
  /** Value of the `Sentry-Hook-Signature` header. */
  signature: string | null;
  /** `SENTRY_CLIENT_SECRET`; undefined when not configured. */
  secret?: string;
  /** Development mode: skip (rather than fail) when the secret is unset. */
  isDev?: boolean;
}

export interface SentryVerificationResult {
  valid: boolean;
  error?: string;
}

export async function verifySentryWebhook(
  input: SentryVerificationInput,
): Promise<SentryVerificationResult> {
  const { rawBody, signature, secret } = input;
  const isDev = input.isDev ?? isDevelopment();

  if (!secret) {
    if (isDev) {
      return { valid: true };
    }
    return { valid: false, error: "Webhook secret not configured" };
  }

  if (rawBody === undefined) {
    return {
      valid: false,
      error: "Raw request body unavailable for signature verification",
    };
  }

  return verifyHmacSignature(rawBody, signature, secret);
}
