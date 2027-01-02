/**
 * Server-only SMS provider for MFA verification codes.
 *
 * This module is the ONLY place Twilio credentials are read or used.
 * It must be imported exclusively from server actions / server code —
 * never from a client component, where `TWILIO_AUTH_TOKEN` would be
 * bundled or exposed. Configuration comes from non-public environment
 * variables (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
 * `TWILIO_PHONE_NUMBER`); no credential value appears in this file,
 * in logs, or in error messages.
 *
 * Fail closed: an unconfigured provider, an invalid phone number, a
 * rate-limited send, a timeout, or a non-2xx provider response all
 * raise `SmsProviderError`. Nothing here falls back to logging the
 * code or pretending a send succeeded.
 *
 * @module lib/security/sms-provider
 */

// Same guard pattern as `@/lib/supabase/server`: a static
// `import "server-only"` breaks Bun test collection, so resolve it
// dynamically and tolerate its absence outside the Next.js bundler.
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (typeof require !== "undefined") require("server-only");
} catch {
  /* safe in tests/builds */
}

import { MemorySlidingWindowLimiter } from "./localRateLimit";
import { buildMfaSmsBody, isValidE164Phone } from "./sms-phone";

export type SmsProviderErrorCode =
  | "unconfigured"
  | "invalid_phone"
  | "invalid_code"
  | "rate_limited"
  | "provider_error"
  | "timeout";

export class SmsProviderError extends Error {
  readonly code: SmsProviderErrorCode;

  constructor(code: SmsProviderErrorCode, message: string) {
    super(message);
    this.name = "SmsProviderError";
    this.code = code;
  }
}

export interface SmsProviderConfig {
  accountSid: string;
  authToken: string;
  phoneNumber: string;
  /** Override for test/staging providers; defaults to api.twilio.com. */
  apiBaseUrl?: string;
  /** Per-request timeout in milliseconds. Defaults to 10_000. */
  timeoutMs?: number;
}

export interface SmsSendResult {
  provider: "twilio";
  providerMessageSid?: string;
}

export type SmsFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

// Placeholder / example values that must never count as configuration.
// Deliberately narrow: a test token such as `test-auth-token` is a
// usable value for test-provider configuration, while the example
// shapes shipped in `.env.*.example` files are not.
const PLACEHOLDER_PATTERN = /^(your[-_]|placeholder|changeme|xxx|example[-_]?)/i;

function isUsable(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0 && !PLACEHOLDER_PATTERN.test(value.trim());
}

/**
 * Read Twilio configuration from an environment-like object.
 * Returns null (unconfigured) when any value is missing, a
 * placeholder, or malformed — callers must fail closed on null.
 */
export function resolveSmsConfig(
  env: Record<string, string | undefined> = process.env,
): SmsProviderConfig | null {
  const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const phoneNumber = env.TWILIO_PHONE_NUMBER?.trim();
  if (!isUsable(accountSid) || !isUsable(authToken) || !isUsable(phoneNumber)) return null;
  if (!accountSid.startsWith("AC")) return null;
  if (!isValidE164Phone(phoneNumber)) return null;
  const apiBaseUrl = env.TWILIO_API_BASE_URL?.trim();
  return {
    accountSid,
    authToken,
    phoneNumber,
    ...(apiBaseUrl ? { apiBaseUrl: apiBaseUrl.replace(/\/+$/, "") } : {}),
  };
}

export function isSmsConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return resolveSmsConfig(env) !== null;
}

/**
 * Twilio Messages API client. The auth token is used only to build
 * the Basic auth header for the request; it is never logged, and
 * provider error bodies are never echoed into errors or logs.
 */
export class TwilioSmsProvider {
  private readonly config: SmsProviderConfig;
  private readonly fetchImpl: SmsFetch;

  constructor(config: SmsProviderConfig, fetchImpl: SmsFetch = globalThis.fetch as SmsFetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async send(to: string, body: string): Promise<SmsSendResult> {
    if (!isValidE164Phone(to)) {
      throw new SmsProviderError("invalid_phone", "Invalid recipient phone number");
    }
    const baseUrl = this.config.apiBaseUrl ?? "https://api.twilio.com";
    const url = `${baseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.config.accountSid)}/Messages.json`;
    const form = new URLSearchParams({ To: to, From: this.config.phoneNumber, Body: body });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 10_000);
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.config.accountSid}:${this.config.authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        signal: controller.signal,
      });
      if (!response.ok) {
        // Status only: the provider body can echo request data and
        // must not flow into logs or client-facing errors.
        throw new SmsProviderError("provider_error", `SMS provider request failed (HTTP ${response.status})`);
      }
      let providerMessageSid: string | undefined;
      try {
        const data = (await response.json()) as { sid?: unknown };
        if (typeof data?.sid === "string") providerMessageSid = data.sid;
      } catch {
        // A 2xx without a parseable body is still a delivered send;
        // only the correlation id is missing.
      }
      return { provider: "twilio", ...(providerMessageSid ? { providerMessageSid } : {}) };
    } catch (error) {
      if (error instanceof SmsProviderError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new SmsProviderError("timeout", "SMS provider request timed out");
      }
      throw new SmsProviderError("provider_error", "SMS provider request failed");
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------------------------------------------------------------------------
// Send rate limiting
//
// The DB rate-limits challenge creation per profile (5 / 15 min), but a
// send can also be triggered with a recycled challenge. Bound sends per
// destination number so one number cannot be flooded: 3 sends per
// 10 minutes. Production runs a single web instance (see
// `localRateLimit.ts`), so the in-memory sliding window is exact.
// A limited send fails closed — it is never queued or retried.
// ---------------------------------------------------------------------------

export interface SmsSendRateLimiter {
  /** Consume one send slot for `phone`; false when the window is full. */
  tryConsume(phone: string): boolean;
}

export function createSmsSendRateLimiter(options?: {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}): SmsSendRateLimiter {
  const limiter = new MemorySlidingWindowLimiter({
    limit: options?.limit ?? 3,
    windowMs: options?.windowMs ?? 10 * 60 * 1000,
    ...(options?.now ? { now: options.now } : {}),
  });
  return {
    tryConsume(phone: string): boolean {
      // Full number as the in-memory key (never logged); masking is
      // for log output only and would collide distinct numbers.
      return limiter.check(`sms-send:${phone}`).success;
    },
  };
}

export const defaultSmsSendRateLimiter = createSmsSendRateLimiter();

/**
 * Send an MFA verification code by SMS through the configured
 * provider. Validates the phone, enforces the per-number send rate
 * limit, builds the fixed template body, and dispatches. Throws
 * `SmsProviderError` on every failure path — callers must report
 * unavailability, never success, when this throws.
 */
export async function sendMfaVerificationSms(options: {
  to: string;
  code: string;
  config?: SmsProviderConfig | null;
  fetchImpl?: SmsFetch;
  rateLimiter?: SmsSendRateLimiter;
}): Promise<SmsSendResult> {
  const config = options.config === undefined ? resolveSmsConfig() : options.config;
  if (!config) {
    throw new SmsProviderError("unconfigured", "SMS provider is not configured");
  }
  if (!isValidE164Phone(options.to)) {
    throw new SmsProviderError("invalid_phone", "Invalid recipient phone number");
  }
  let body: string;
  try {
    body = buildMfaSmsBody(options.code);
  } catch {
    throw new SmsProviderError("invalid_code", "Invalid MFA code format");
  }
  const limiter = options.rateLimiter ?? defaultSmsSendRateLimiter;
  if (!limiter.tryConsume(options.to)) {
    throw new SmsProviderError("rate_limited", "SMS send rate limit exceeded");
  }
  const provider = new TwilioSmsProvider(config, options.fetchImpl);
  return provider.send(options.to, body);
}
