/**
 * OAuth signup context capture edge handler.
 *
 * The Kong `oauth-signup-capture` plugin calls this service-only route on
 * `/auth/v1/callback` and `/auth/v1/token?grant_type=id_token` with the
 * gateway-observed IP and User-Agent. The context is stored in a short-lived
 * table and linked to the new auth user by GoTrue's after-user-created hook.
 * Raw IP and User-Agent are logged only as presence booleans.
 */

import { AppError } from "../../_shared/errors.ts";
import { isValidIpLiteral } from "../../_shared/ip.ts";
import { logger } from "../../_shared/logger.ts";
import { requireServiceAuth } from "../../_shared/service-auth.ts";
import { oauthContextSchema } from "./schemas.ts";
import type { AuthContext } from "./types.ts";

function json(
  data: unknown,
  ctx: AuthContext,
  status = 200,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...ctx.corsHeaders, "Content-Type": "application/json" },
  });
}

function sanitizeUserAgent(value: string): string | null {
  let cleaned = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const isControl = code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
    cleaned += isControl ? " " : char;
  }
  const normalized = cleaned.trim().slice(0, 500);
  return normalized || null;
}

export async function handleOAuthContextCapture(
  body: unknown,
  ctx: AuthContext,
): Promise<Response> {
  requireServiceAuth(ctx.request);

  const parsed = oauthContextSchema.parse(body);
  const state = parsed.state ? parsed.state.toLowerCase() : null;
  const provider = parsed.provider ? parsed.provider.toLowerCase() : null;
  const subject = parsed.subject?.trim() || null;
  const rawIp = parsed.client_ip?.trim() ?? "";
  const clientIp = rawIp && isValidIpLiteral(rawIp) ? rawIp : null;
  const userAgent = parsed.user_agent ? sanitizeUserAgent(parsed.user_agent) : null;

  const { data, error } = await ctx.supabase.rpc(
    "record_oauth_signup_context",
    {
      p_state: state,
      p_provider: provider,
      p_subject: subject,
      p_client_ip: clientIp,
      p_user_agent: userAgent,
    },
  );

  if (error) {
    logger.error("OAuth signup context capture failed", {
      requestId: ctx.requestId,
      error: error.message,
    });
    throw new AppError(
      "Could not record OAuth signup context",
      "OAUTH_CONTEXT_CAPTURE_FAILED",
      500,
    );
  }

  logger.info("OAuth signup context captured", {
    requestId: ctx.requestId,
    hasState: state !== null,
    provider,
    hasClientIp: clientIp !== null,
    hasUserAgent: userAgent !== null,
  });

  return json({ success: true, data: { captured: true, id: data ?? null } }, ctx);
}
