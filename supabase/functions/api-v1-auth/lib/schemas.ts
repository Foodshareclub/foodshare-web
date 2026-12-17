/**
 * Auth API Zod schemas
 *
 * Rate schemas migrated from api-v1-login-rate.
 * Verify schemas are new for email verification endpoints.
 */

import { z } from "zod";

// =============================================================================
// Rate Schemas
// =============================================================================

// The caller identifies the account, never the network. The IP is derived from
// the request by `getClientIp`; a body field that claimed one was believed, and
// the blocklist counted the value the attacker chose.
export const rateCheckSchema = z.object({
  email: z.email(),
});

export const rateRecordSchema = z.object({
  email: z.email(),
  userAgent: z.string().optional(),
  appPlatform: z.enum(["ios", "android", "web"]).optional(),
  appVersion: z.string().optional(),
  success: z.boolean(),
  failureReason: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// =============================================================================
// Verify Schemas
// =============================================================================

export const verifySendSchema = z.object({
  email: z.email(),
});

export const verifyConfirmSchema = z.object({
  email: z.email(),
  code: z.string().length(6).regex(/^\d{6}$/, "Code must be 6 digits"),
});

export const verifyResendSchema = z.object({
  email: z.email(),
});

export const appleSignInSchema = z.object({
  identityToken: z.string().min(1, "Identity token is required"),
  nonce: z.string().optional(),
  email: z.email().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
});

// =============================================================================
// OAuth Signup Context (service-only; called by the Kong capture plugin)
// =============================================================================

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const oauthContextSchema = z.object({
  state: z.string().regex(UUID_PATTERN, "state must be a UUID").nullable()
    .optional(),
  provider: z.string().regex(/^[a-z0-9_]{1,32}$/, "provider is invalid")
    .nullable().optional(),
  subject: z.string().min(1).max(255).nullable().optional(),
  client_ip: z.string().min(1).max(64).nullable().optional(),
  user_agent: z.string().max(500).nullable().optional(),
}).refine((value) => Boolean(value.state || value.provider), {
  message: "state or provider is required",
}).refine((value) => !value.subject || Boolean(value.provider), {
  message: "subject requires a provider",
});

// =============================================================================
// Inferred Types
// =============================================================================

export type RateCheckBody = z.infer<typeof rateCheckSchema>;
export type RateRecordBody = z.infer<typeof rateRecordSchema>;
export type VerifySendBody = z.infer<typeof verifySendSchema>;
export type VerifyConfirmBody = z.infer<typeof verifyConfirmSchema>;
export type VerifyResendBody = z.infer<typeof verifyResendSchema>;
