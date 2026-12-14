/**
 * Multi-Mode Authentication
 *
 * Handles different authentication modes for the unified notification API:
 * - none: Public endpoints (health, stats)
 * - jwt: Standard user authentication
 * - service: Internal service-to-service (cron, other functions)
 * - webhook: External webhook verification (signature-based)
 * - admin: Admin operations (JWT + admin role check)
 *
 * @module api-v1-notifications/auth
 */

import { createClient } from "@supabase/supabase-js";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import type { AuthMode, AuthResult } from "./types.ts";
import { logger } from "../../_shared/logger.ts";
import { getSecret, getSecretSync } from "../../_shared/vault.ts";
import { timingSafeEqual } from "../../_shared/utils.ts";

const getSupabaseUrl = () => getSecretSync("SUPABASE_URL")!;
const getSupabaseServiceRoleKey = () => getSecretSync("SUPABASE_SERVICE_ROLE_KEY")!;
const getSupabaseAnonKey = () => Deno.env.get("SUPABASE_ANON_KEY")!;

// Webhook secrets
const getWebhookSecrets = (): Record<string, string> => ({
  resend: Deno.env.get("RESEND_WEBHOOK_SECRET") || "",
  brevo: Deno.env.get("BREVO_WEBHOOK_SECRET") || "",
  ses: Deno.env.get("AWS_SES_WEBHOOK_SECRET") || "",
  mailersend: Deno.env.get("MAILERSEND_WEBHOOK_SECRET") || "",
  fcm: Deno.env.get("FCM_WEBHOOK_SECRET") || "",
  apns: Deno.env.get("APNS_WEBHOOK_SECRET") || "",
});

/**
 * Get service role Supabase client (shared singleton)
 */
export const getServiceClient = getSupabaseClient;

/**
 * Authenticate request based on mode
 */
export async function authenticate(
  req: Request,
  mode: AuthMode,
  provider?: string,
  rawBody?: string,
): Promise<AuthResult> {
  switch (mode) {
    case "none":
      return { authenticated: true };

    case "jwt":
      return await authenticateJWT(req);

    case "service":
      return await authenticateService(req);

    case "webhook":
      return await authenticateWebhook(req, provider, rawBody);

    case "admin":
      return await authenticateAdmin(req);

    default:
      return { authenticated: false, error: "Invalid auth mode" };
  }
}

/**
 * JWT authentication (standard user auth)
 */
async function authenticateJWT(req: Request): Promise<AuthResult> {
  const authHeader = req.headers.get("Authorization");

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return {
      authenticated: false,
      error: "Missing or invalid Authorization header",
    };
  }

  const token = authHeader.replace("Bearer ", "");

  try {
    const supabase = createClient(getSupabaseUrl(), getSupabaseAnonKey(), {
      auth: { persistSession: false },
      global: {
        headers: { Authorization: `Bearer ${token}` },
      },
    });

    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user) {
      logger.warn("JWT authentication failed", { error: error?.message });
      return { authenticated: false, error: "Invalid or expired token" };
    }

    return {
      authenticated: true,
      userId: user.id,
    };
  } catch (error) {
    logger.error("JWT authentication error", error as Error);
    return { authenticated: false, error: "Authentication failed" };
  }
}

/**
 * Service authentication (internal service-to-service)
 * Validates service role key or internal secret
 */
async function authenticateService(req: Request): Promise<AuthResult> {
  const authHeader = req.headers.get("Authorization");
  const apiKey = req.headers.get("apikey") || req.headers.get("x-api-key") ||
    req.headers.get("x-webhook-secret");
  const serviceKey = getSupabaseServiceRoleKey();
  const internalSecret = await resolveInternalSecret();

  // Check for service role key in Authorization header
  if (serviceKey && authHeader !== null && timingSafeEqual(authHeader, `Bearer ${serviceKey}`)) {
    return { authenticated: true };
  }

  // Check for internal service secret in Authorization header
  if (
    internalSecret && authHeader !== null && timingSafeEqual(authHeader, `Bearer ${internalSecret}`)
  ) {
    return { authenticated: true };
  }

  // The anon key was previously accepted as a service credential. It is not
  // one: every client has it, so accepting it made service routes public.
  // Only the service-role key or the internal service secret is accepted.
  if (apiKey) {
    if (serviceKey && timingSafeEqual(apiKey, serviceKey)) return { authenticated: true };
    if (internalSecret && timingSafeEqual(apiKey, internalSecret)) return { authenticated: true };
    return { authenticated: false, error: "Invalid service credentials" };
  }

  // Do not trust the Host header. A caller controls it, and treating
  // `Host: kong` or `Host: localhost` as proof of an internal request let
  // anyone call service-mode routes without a credential. Database triggers
  // already present INTERNAL_SERVICE_SECRET, so no internal caller depends on
  // this fallback.
  return { authenticated: false, error: "Missing Authorization or API key header" };
}

/**
 * The exact bytes a provider signed. `captureRawBody` fills `rawBody`.
 *
 * Do not fall back to re-serializing the parsed object: that changes
 * whitespace and key order and verifies bytes the provider never signed. A
 * missing capture becomes an empty body, which fails authentication.
 */
export function selectWebhookBody(ctx: { rawBody?: string }): string {
  return ctx.rawBody ?? "";
}

/**
 * The internal service secret, from the environment or the Vault.
 *
 * The database triggers read the same secret from `vault.decrypted_secrets`
 * to authenticate the webhook they post, so the two sides must agree on one
 * value. The environment is checked first because it is the copy that is
 * already in the worker; the Vault is the fallback, and it is the only copy
 * the database can reach.
 */
async function resolveInternalSecret(): Promise<string | undefined> {
  const fromEnv = Deno.env.get("INTERNAL_SERVICE_SECRET") ||
    Deno.env.get("WEBHOOK_SECRET");
  if (fromEnv) return fromEnv;
  return await getSecret("INTERNAL_SERVICE_SECRET");
}

/**
 * Webhook authentication (signature verification)
 */
async function authenticateWebhook(
  req: Request,
  provider?: string,
  rawBody?: string,
): Promise<AuthResult> {
  if (!provider) {
    return { authenticated: false, error: "Provider not specified" };
  }

  const secret = getWebhookSecrets()[provider];

  if (!secret) {
    logger.warn("Webhook secret not configured", { provider });
    // For development, allow webhooks without secrets
    if (Deno.env.get("ENVIRONMENT") === "development") {
      return { authenticated: true };
    }
    return { authenticated: false, error: "Webhook secret not configured" };
  }

  try {
    // Provider-specific signature verification
    switch (provider) {
      case "resend":
        return await verifyResendSignature(req, secret, rawBody);
      case "brevo":
        return verifyBrevoSignature(req, secret);
      case "ses":
        return verifySESSignature(req, secret, rawBody);
      case "mailersend":
        return await verifyMailerSendSignature(req, secret, rawBody);
      case "fcm":
      case "apns":
        // FCM and APNs don't have webhook verification, check secret header
        return verifySecretHeader(req, secret);
      default:
        return { authenticated: false, error: "Unknown provider" };
    }
  } catch (error) {
    logger.error("Webhook verification error", error as Error, { provider });
    return { authenticated: false, error: "Webhook verification failed" };
  }
}

/**
 * Admin authentication (JWT + admin role check OR service role key)
 * Service role key is accepted for cron jobs and internal service calls
 */
async function authenticateAdmin(req: Request): Promise<AuthResult> {
  const authHeader = req.headers.get("Authorization");

  // Extract token from Bearer header
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

  // Check if this is a service role key (for cron jobs)
  if (token && timingSafeEqual(token, getSupabaseServiceRoleKey() ?? "")) {
    logger.info("Admin auth via service role key (cron/internal)");
    return { authenticated: true, isAdmin: true };
  }

  // Also check for internal service secret
  const internalSecret = (await getSecret("INTERNAL_SERVICE_SECRET")) ||
    Deno.env.get("INTERNAL_SERVICE_SECRET");
  if (token && internalSecret && timingSafeEqual(token, internalSecret)) {
    logger.info("Admin auth via internal service secret");
    return { authenticated: true, isAdmin: true };
  }

  // Otherwise verify JWT
  const jwtResult = await authenticateJWT(req);

  if (!jwtResult.authenticated || !jwtResult.userId) {
    return jwtResult;
  }

  // Check admin role
  try {
    const supabase = getServiceClient();

    // Roles live in `user_roles` (profile_id → role_id → roles.name), not
    // as a `role` column on `profiles`. The old query raised a column error,
    // which this code reported as "Profile not found" — so every admin
    // notification was refused, including to actual administrators.
    const { data: userRoles, error } = await supabase
      .from("user_roles")
      .select("roles!inner(name)")
      .eq("profile_id", jwtResult.userId);

    if (error) {
      logger.warn("Admin check failed - role lookup error", {
        userId: jwtResult.userId,
        error: error.message,
      });
      return { authenticated: false, error: "Role lookup failed" };
    }

    const roles = (userRoles ?? [])
      .map((r) => (r as { roles?: { name?: string } | null }).roles?.name)
      .filter((n): n is string => typeof n === "string");

    if (!roles.includes("admin") && !roles.includes("superadmin")) {
      logger.warn("Admin check failed - insufficient permissions", {
        userId: jwtResult.userId,
        roles,
      });
      return { authenticated: false, error: "Admin access required" };
    }

    return {
      authenticated: true,
      userId: jwtResult.userId,
      isAdmin: true,
    };
  } catch (error) {
    logger.error("Admin authentication error", error as Error);
    return { authenticated: false, error: "Admin check failed" };
  }
}

// =============================================================================
// Provider-Specific Signature Verification
// =============================================================================

async function verifyResendSignature(
  req: Request,
  secret: string,
  rawBody?: string,
): Promise<AuthResult> {
  const signature = req.headers.get("resend-signature");

  if (!signature || !rawBody) {
    return { authenticated: false, error: "Missing signature or body" };
  }

  // Resend uses HMAC-SHA256
  // Format: "t=timestamp,v1=signature"
  const parts = signature.split(",");
  const timestamp = parts.find((p) => p.startsWith("t="))?.split("=")[1];
  const sig = parts.find((p) => p.startsWith("v1="))?.split("=")[1];

  if (!timestamp || !sig) {
    return { authenticated: false, error: "Invalid signature format" };
  }

  // Verify timestamp (max 5 minutes old)
  const now = Math.floor(Date.now() / 1000);
  if (now - parseInt(timestamp) > 300) {
    return { authenticated: false, error: "Signature expired" };
  }

  const payload = `${timestamp}.${rawBody}`;
  const expectedSig = await computeHmacSha256(payload, secret);

  if (constantTimeCompare(sig, expectedSig)) {
    return { authenticated: true };
  }

  return { authenticated: false, error: "Invalid signature" };
}

function verifyBrevoSignature(req: Request, secret: string): AuthResult {
  const signature = req.headers.get("x-brevo-signature");

  if (!signature) {
    return { authenticated: false, error: "Missing signature" };
  }

  // Brevo uses simple secret comparison
  if (constantTimeCompare(signature, secret)) {
    return { authenticated: true };
  }

  return { authenticated: false, error: "Invalid signature" };
}

function verifySESSignature(
  req: Request,
  secret: string,
  _rawBody?: string,
): AuthResult {
  // AWS SES uses SNS, which has its own signature verification
  // For now, use secret header comparison
  return verifySecretHeader(req, secret);
}

async function verifyMailerSendSignature(
  req: Request,
  secret: string,
  rawBody?: string,
): Promise<AuthResult> {
  const signature = req.headers.get("mailersend-signature");

  if (!signature || !rawBody) {
    return { authenticated: false, error: "Missing signature or body" };
  }

  const expectedSig = await computeHmacSha256(rawBody, secret);

  if (constantTimeCompare(signature, expectedSig)) {
    return { authenticated: true };
  }

  return { authenticated: false, error: "Invalid signature" };
}

function verifySecretHeader(req: Request, secret: string): AuthResult {
  const providedSecret = req.headers.get("x-webhook-secret") ||
    req.headers.get("x-secret");

  if (!providedSecret) {
    return { authenticated: false, error: "Missing secret header" };
  }

  if (constantTimeCompare(providedSecret, secret)) {
    return { authenticated: true };
  }

  return { authenticated: false, error: "Invalid secret" };
}

// =============================================================================
// Crypto Utilities
// =============================================================================

async function computeHmacSha256(data: string, key: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(key);
  const dataBuffer = encoder.encode(data);

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, dataBuffer);
  const hashArray = Array.from(new Uint8Array(signature));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }

  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return result === 0;
}
