import { created, type HandlerContext } from "../../../_shared/api-handler.ts";
import { ServerError, ValidationError } from "../../../_shared/errors.ts";
import { logger } from "../../../_shared/logger.ts";
import { getAdminClient } from "../../../_shared/supabase.ts";
import type { SubmitAppealInput } from "../schemas.ts";

/**
 * POST / — submit a moderation appeal.
 *
 * Public endpoint (requireAuth: false): the appellant may be signed out or
 * their account may be closed. Abuse control is layered, not singular:
 *
 *  1. Handler-level IP rate limit (5/hour, distributed via check_rate_limit,
 *     fails closed) — set in index.ts.
 *  2. Honeypot (`website`) — rejected by the schema (max 0).
 *  3. Schema bounds mirroring the table CHECKs.
 *  4. Anonymous appellants must leave a contact email — no contact, no
 *     remedy path, so the handler refuses rather than files an unanswerable
 *     appeal.
 *
 * The write goes through the service-role client: the `appeals` table has no
 * client-facing INSERT policy (and client roles hold no write grants at all),
 * so this handler is the only insert path. `appellant_user_id` is a
 * self-attested hint for moderators, never an identity proof — documented on
 * the column.
 */
export async function handlePost(ctx: HandlerContext): Promise<Response> {
  const body = ctx.body as SubmitAppealInput;

  // Honeypot defense-in-depth: the schema already rejects any value; if a
  // future route wiring bypasses the schema, this still catches a filled trap.
  if (typeof body.website === "string" && body.website.length > 0) {
    throw new ValidationError("Invalid appeal submission");
  }

  const isAnonymous = !body.appellant_user_id;
  if (isAnonymous && !body.contact_email) {
    throw new ValidationError(
      "A contact email is required so we can reply to your appeal",
    );
  }

  const client = ctx.rpcClient ?? getAdminClient();

  const { data, error } = await client
    .from("appeals")
    .insert({
      action_type: body.action_type,
      reference_id: body.reference_id ?? null,
      appellant_user_id: body.appellant_user_id ?? null,
      contact_email: body.contact_email ?? null,
      message: body.message,
      status: "pending",
    })
    .select("id")
    .single();

  if (error) {
    // Never echo the driver message: it can carry table/column internals.
    logger.error("Appeal insert failed", { code: error.code });
    throw new ServerError("Could not file your appeal. Please try again.");
  }

  logger.info("Appeal filed", {
    appealId: data.id,
    actionType: body.action_type,
    anonymous: isAnonymous,
  });

  return created({ id: data.id as string }, ctx);
}
