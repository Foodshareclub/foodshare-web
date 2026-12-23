/**
 * Privacy DSAR route handlers (t_d7ca8c7b).
 *
 * POST / — intake: queue the caller's own DSAR through the web_form channel.
 *   The RPC self-proves identity via the authenticated session and returns
 *   the request with its 30-day SLA due date; idempotent while an open
 *   request exists (the RPC dedupes).
 *
 * GET / — the caller's own requests, newest first, with SLA state (status,
 *   received/due timestamps, days remaining). Self-scoped: profile_id is
 *   always the caller's userId.
 *
 * GET /?action=export — the caller's own completed export payload. The
 *   export is generated asynchronously by the nightly queue; while no
 *   completed export exists the caller gets 404 (the request row itself
 *   still shows progress via GET /). Owner-only by construction: the export
 *   row is matched on the caller's profile_id.
 *
 * All queries ride the service client (the DSAR tables are service-role-only
 * by grant shape; `ctx.rpcClient` is the sanctioned test seam, production
 * leaves it unset and the handler builds the client itself); every filter is
 * pinned to the caller's userId from the verified JWT — there is no
 * profile_id parameter anywhere.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { AuthenticationError, DatabaseError, NotFoundError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { getAdminClient } from "../../_shared/supabase.ts";
import { SERVICE } from "./config.ts";

const VERSION = "1.0.0";

interface DsarRequestRow {
  id: string;
  status: string;
  channel: string;
  received_at: string;
  due_at: string;
  completed_at: string | null;
}

export async function handlePost(ctx: HandlerContext): Promise<Response> {
  const { userId } = ctx;
  if (!userId) {
    throw new AuthenticationError();
  }

  const supabaseAdmin = ctx.rpcClient ?? getAdminClient();
  const notes = typeof ctx.body === "object" && ctx.body !== null &&
      typeof (ctx.body as { notes?: unknown }).notes === "string"
    ? (ctx.body as { notes: string }).notes
    : null;

  const { data, error } = await supabaseAdmin.rpc("request_dsar_access", {
    p_profile_id: userId,
    p_channel: "web_form",
    p_notes: notes,
  });
  if (error) {
    logger.error("privacy: DSAR intake failed", { userId, error: error.message });
    throw new DatabaseError("Could not submit your request. Please try again.");
  }

  const { data: row, error: rowError } = await supabaseAdmin
    .from("privacy_dsar_requests")
    .select("id, status, channel, received_at, due_at, completed_at")
    .eq("id", data as string)
    .eq("profile_id", userId)
    .single();
  if (rowError || !row) {
    logger.error("privacy: DSAR request read-back failed", {
      userId,
      error: rowError?.message,
    });
    throw new DatabaseError("Could not confirm your request. Please try again.");
  }

  logger.info("privacy: DSAR intake", {
    userId,
    requestId: (row as DsarRequestRow).id,
  });

  return ok(
    {
      service: SERVICE,
      version: VERSION,
      request: row,
      message:
        "Your request is registered. We will email you when your data export is ready — you have up to 30 days by law, and the export is generated automatically.",
    },
    ctx,
  );
}

export async function handleGet(ctx: HandlerContext): Promise<Response> {
  const { userId } = ctx;
  if (!userId) {
    throw new AuthenticationError();
  }

  const supabaseAdmin = ctx.rpcClient ?? getAdminClient();
  const action = typeof ctx.query?.action === "string" ? ctx.query.action : undefined;

  if (action === "export") {
    const { data: exportRow, error } = await supabaseAdmin
      .from("privacy_dsar_exports")
      .select("payload, payload_md5, created_at")
      .eq("profile_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      logger.error("privacy: export read failed", {
        userId,
        error: error.message,
      });
      throw new DatabaseError("Could not load your export.");
    }
    if (!exportRow) {
      throw new NotFoundError("DSAR export");
    }
    return ok(
      {
        service: SERVICE,
        version: VERSION,
        export: exportRow,
      },
      ctx,
    );
  }

  const { data: rows, error } = await supabaseAdmin
    .from("privacy_dsar_requests")
    .select("id, status, channel, received_at, due_at, completed_at")
    .eq("profile_id", userId)
    .order("received_at", { ascending: false })
    .limit(20);
  if (error) {
    logger.error("privacy: request list failed", {
      userId,
      error: error.message,
    });
    throw new DatabaseError("Could not load your requests.");
  }

  const now = Date.now();
  const requests = ((rows ?? []) as DsarRequestRow[]).map((r) => ({
    ...r,
    daysRemaining: Math.max(
      0,
      Math.ceil((new Date(r.due_at).getTime() - now) / 86_400_000),
    ),
  }));

  return ok(
    {
      service: SERVICE,
      version: VERSION,
      requests,
    },
    ctx,
  );
}
