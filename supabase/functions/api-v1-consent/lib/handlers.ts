/**
 * Consent Route Handlers
 *
 * record / withdraw / current against public.consent_receipts (service-role
 * client; the table is not client-writable). The audit trail is written by
 * the DB trigger (consent_receipts_audit -> audit_logs), not here.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { ValidationError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import { type RecordBody, recordSchema, withdrawSchema } from "./schemas.ts";

const SERVICE = "api-v1-consent";
const POLICY_VERSION = "2026-12-22";

function generateReceiptId(): string {
  const hex = crypto.randomUUID().replaceAll("-", "");
  return `cr_${hex.slice(0, 16)}`;
}

/**
 * Best-effort IP hash for the consent record. Salted sha256 when a salt is
 * configured; null otherwise (privacy-preserving: never store the raw
 * address, and never hash with a value an operator did not choose).
 */
async function hashClientIp(request: Request): Promise<string | null> {
  const salt = Deno.env.get("CONSENT_IP_SALT");
  if (!salt) return null;
  const ip = request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!ip) return null;
  const data = new TextEncoder().encode(`${salt}:${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function subjectOf(ctx: HandlerContext, visitorId?: string): {
  userId: string | null;
  visitorId: string | null;
} {
  const userId = ctx.userId ?? null;
  const vid = visitorId ?? null;
  if (!userId && !vid) {
    throw new ValidationError(
      "visitorId is required for anonymous consent (or authenticate)",
    );
  }
  return { userId, visitorId: userId ? null : vid };
}

export async function handleRecord(ctx: HandlerContext): Promise<Response> {
  const body = recordSchema.parse(ctx.body) as RecordBody;
  const { userId, visitorId } = subjectOf(ctx, body.visitorId);
  // Test seam, mirroring api-v1-privacy: production leaves ctx.rpcClient
  // unset and the service-role client is built here; tests inject a fake.
  const supabase = ctx.rpcClient ?? getSupabaseClient();

  const receiptId = generateReceiptId();
  const { error } = await supabase.from("consent_receipts").insert({
    receipt_id: receiptId,
    user_id: userId ?? undefined,
    visitor_id: visitorId ?? undefined,
    purposes: body.purposes,
    policy_version: body.policyVersion ?? POLICY_VERSION,
    source: body.source ?? "web",
    ip_hash: (await hashClientIp(ctx.request)) ?? undefined,
    user_agent: ctx.request.headers.get("user-agent")?.slice(0, 256) ?? undefined,
  });
  if (error) {
    logger.error("consent record insert failed", {
      service: SERVICE,
      error: error.message,
    });
    throw new ValidationError("consent record failed");
  }

  logger.info("consent recorded", {
    service: SERVICE,
    receiptId,
    subject: userId ? "user" : "visitor",
  });
  return ok({ receiptId, recorded: true }, ctx, 201);
}

export async function handleWithdraw(ctx: HandlerContext): Promise<Response> {
  const body = withdrawSchema.parse(ctx.body);
  const { userId, visitorId } = subjectOf(ctx, body.visitorId);
  const supabase = ctx.rpcClient ?? getSupabaseClient();

  // Withdrawal honours the latest ACTIVE receipt for the subject: stamp it
  // withdrawn_at (the trigger writes the audit row). Never deletes — the
  // Art. 7(1) proof of the consent history survives.
  let query = supabase.from("consent_receipts").update({
    withdrawn_at: new Date().toISOString(),
  }).is("withdrawn_at", null);

  if (body.receiptId) {
    query = query.eq("receipt_id", body.receiptId);
  }
  if (userId) {
    query = query.eq("user_id", userId);
  } else {
    query = query.eq("visitor_id", visitorId!);
  }

  const { data, error } = await query.select("receipt_id, purposes, withdrawn_at").maybeSingle();
  if (error) {
    logger.error("consent withdraw update failed", {
      service: SERVICE,
      error: error.message,
    });
    throw new ValidationError("consent withdrawal failed");
  }
  if (!data) {
    // Idempotent: no active receipt to withdraw (already withdrawn or never
    // recorded). Withdrawal of a non-existent consent is still honoured —
    // the subject's latest state is "no active consent".
    return ok({ withdrawn: true, receiptId: body.receiptId ?? null }, ctx);
  }

  logger.info("consent withdrawn", {
    service: SERVICE,
    receiptId: data.receipt_id,
    subject: userId ? "user" : "visitor",
  });
  return ok({ withdrawn: true, receiptId: data.receipt_id }, ctx);
}

export async function handleCurrent(ctx: HandlerContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const visitorId = url.searchParams.get("visitorId") ?? undefined;
  const { userId, visitorId: vid } = subjectOf(ctx, visitorId);
  const supabase = ctx.rpcClient ?? getSupabaseClient();

  let query = supabase.from("consent_receipts").select(
    "receipt_id, purposes, policy_version, source, created_at, withdrawn_at",
  ).order("created_at", { ascending: false }).limit(1);

  if (userId) {
    query = query.eq("user_id", userId);
  } else {
    query = query.eq("visitor_id", vid!);
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    logger.error("consent current read failed", {
      service: SERVICE,
      error: error.message,
    });
    throw new ValidationError("consent lookup failed");
  }

  if (!data) {
    return ok({ consented: false, purposes: {}, receiptId: null }, ctx);
  }
  const active = data.withdrawn_at === null;
  return ok({
    consented: active,
    purposes: active ? data.purposes : {},
    policyVersion: data.policy_version,
    receiptId: data.receipt_id,
    withdrawnAt: data.withdrawn_at,
  }, ctx);
}
