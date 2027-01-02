/**
 * Tailscale Webhook Handler
 *
 * Handles Tailscale tailnet management webhook events:
 * - nodeCreated, nodeDeleted, policyUpdate, user events, etc.
 * - subnetIPForwardingNotEnabled, exitNodeIPForwardingNotEnabled
 * - SSH session events
 *
 * See: https://supabase.com/docs/guides/functions/webhooks
 *
 * CRITICAL: Always returns 200 to prevent retry storms from Tailscale.
 * Webhook delivery is at-least-once, so idempotent handling is required.
 */

import { createAPIHandler, type HandlerContext } from "../_shared/api-handler.ts";
import { logger } from "../_shared/logger.ts";
import { verifyTailscaleWebhook } from "./lib/webhook-verification.ts";

const VERSION = "1.0.0";
const SERVICE = "api-v1-tailscale-webhook";

// Tailscale webhook secret from environment or GitHub secrets
const TAILSCALE_WEBHOOK_SECRET: string | undefined = Deno.env.get("TAILSCALE_WEBHOOK_SECRET");

const TAILSCALE_AUTH_KEY: string | undefined = Deno.env.get("TAILSCALE_AUTH_KEY");

const VPS_HOST: string | undefined = Deno.env.get("VPS_HOST") || "api.foodshare.club";

// =============================================================================
// Route Handlers
// =============================================================================

// Webhook payloads are untrusted JSON: `ctx.body` is `unknown` and the
// raw-body fallback parses to `unknown`. Only a non-empty string `type`
// (preferred) or `event` names an event; anything else falls through.
function webhookEventType(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["type", "event"] as const) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate !== "") return candidate;
  }
  return undefined;
}

async function handlePost(ctx: HandlerContext): Promise<Response> {
  const url = new URL(ctx.request.url);

  // Parse body from context. Event parsing uses the exact captured bytes;
  // signature verification (below) does too.
  const rawBody = ctx.rawBody ?? "";
  const body = ctx.body;

  // Log the incoming webhook event
  logger.info("Tailscale webhook received", {
    service: SERVICE,
    hostname: ctx.request.headers.get("X-Tailscale-Hostname") || "unknown",
    source: ctx.request.headers.get("X-Forwarded-For") || "unknown",
    hasSecret: !!TAILSCALE_WEBHOOK_SECRET,
    bodyType: url.searchParams.get("type") || "unknown",
  });

  // Verify the signature over the exact captured bytes. A missing secret
  // fails closed outside development (see webhook-verification.ts).
  const verification = await verifyTailscaleWebhook({
    rawBody: ctx.rawBody,
    signature: ctx.request.headers.get("X-Tailscale-Signature"),
    secret: TAILSCALE_WEBHOOK_SECRET,
  });

  if (!verification.valid) {
    logger.warn("Tailscale webhook rejected", {
      error: verification.error,
      service: SERVICE,
    });
    // Return 200 to prevent retry storms - Tailscale delivers at-least-once
    return new Response(
      JSON.stringify({ ok: false, error: verification.error ?? "Invalid signature" }),
      {
        status: 200,
        headers: { ...ctx.corsHeaders, "Content-Type": "application/json" },
      },
    );
  }

  // Parse the event type from the body
  let event = "policyUpdate";
  if (body && typeof body === "object") {
    event = webhookEventType(body) ?? "policyUpdate";
  } else if (rawBody) {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      event = webhookEventType(parsed) ?? "policyUpdate";
    } catch {
      // default to policyUpdate
    }
  }

  // Handle the event based on type - all handled in try/catch to always return 200
  try {
    // Handle based on event type
    if (event === "nodeCreated") {
      // Handle node created - could trigger onboarding, ACL updates
    } else if (event === "nodeDeleted") {
      // Handle node deleted - could trigger cleanup, ACL updates
    } else if (event === "nodeKeyExpired") {
      // Handle node key expired - could trigger key rotation
    } else if (event === "nodeKeyExpiringInOneDay") {
      // Handle node key expiring in 1 day - could trigger proactive rotation
    } else if (event === "nodeApproved") {
      // Handle node approved - could trigger ACL updates
    } else if (event === "nodeNeedsSignature") {
      // Handle node needs signature - could trigger signature request
    } else if (event === "nodeSigned") {
      // Handle node signed - could trigger post-signature actions
    } else if (event === "policyUpdate") {
      // Handle policy update - most common: re-advertise routes
      // Could trigger Tailscale up command on VPS to pick up new policies
    } else if (event === "userCreated") {
      // Handle user created
    } else if (event === "userSuspended") {
      // Handle user suspended
    } else if (event === "userRestored") {
      // Handle user restored
    } else if (event === "userDeleted") {
      // Handle user deleted
    } else if (event === "userApproved") {
      // Handle user approved
    } else if (event === "userRoleUpdated") {
      // Handle user role updated
    } else if (event === "subnetIPForwardingNotEnabled") {
      // Handle subnet IP forwarding not enabled
    } else if (event === "exitNodeIPForwardingNotEnabled") {
      // Handle exit node IP forwarding not enabled
    } else if (event === "SSH_session") {
      // Handle SSH session event
    } else {
      logger.warn("Unsupported Tailscale webhook event type", { event, service: SERVICE });
    }
  } catch (error) {
    logger.error("Error handling Tailscale webhook event", {
      event,
      error: error instanceof Error ? error.message : String(error),
      service: SERVICE,
    });
  }

  // CRITICAL: Always return 200 to Tailscale to prevent retry storms
  // Tailscale webhook delivery is at-least-once, so idempotent handling is required
  return new Response(
    JSON.stringify({
      ok: true,
      event,
      timestamp: new Date().toISOString(),
      status: "processed",
    }),
    {
      status: 200,
      headers: { ...ctx.corsHeaders, "Content-Type": "application/json" },
    },
  );
}

async function handleGet(ctx: HandlerContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const mode = url.searchParams.get("mode");

  if (mode === "health") {
    return new Response(
      JSON.stringify({
        status: "healthy",
        service: SERVICE,
        version: VERSION,
        webhookSecretConfigured: !!TAILSCALE_WEBHOOK_SECRET,
        authKeyConfigured: !!TAILSCALE_AUTH_KEY,
        vpsHost: VPS_HOST,
        events: [
          "nodeCreated",
          "nodeDeleted",
          "nodeApproved",
          "nodeKeyExpired",
          "policyUpdate",
          "userCreated",
          "userSuspended",
          "subnetIPForwardingNotEnabled",
          "exitNodeIPForwardingNotEnabled",
        ],
      }),
      {
        status: 200,
        headers: { ...ctx.corsHeaders, "Content-Type": "application/json" },
      },
    );
  }

  // List supported events
  return new Response(
    JSON.stringify({
      service: SERVICE,
      version: VERSION,
      supportedEvents: [
        "nodeCreated",
        "nodeNeedsApproval",
        "nodeApproved",
        "nodeKeyExpiringInOneDay",
        "nodeKeyExpired",
        "nodeDeleted",
        "nodeNeedsSignature",
        "nodeSigned",
        "policyUpdate",
        "userCreated",
        "userNeedsApproval",
        "userSuspended",
        "userRestored",
        "userDeleted",
        "userApproved",
        "userRoleUpdated",
        "subnetIPForwardingNotEnabled",
        "exitNodeIPForwardingNotEnabled",
        "SSH_session",
      ],
    }),
    {
      status: 200,
      headers: { ...ctx.corsHeaders, "Content-Type": "application/json" },
    },
  );
}

// =============================================================================
// API Handler
// =============================================================================

Deno.serve(createAPIHandler({
  service: SERVICE,
  version: VERSION,
  requireAuth: false,
  csrf: false,
  // Signature verification must run over the exact bytes on the wire;
  // the parsed body re-serializes with different whitespace/key order.
  captureRawBody: true,
  rateLimit: {
    limit: 100,
    windowMs: 60_000,
    keyBy: "ip",
  },
  routes: {
    GET: { handler: handleGet, requireAuth: false },
    POST: { handler: handlePost, requireAuth: false },
  },
}));
