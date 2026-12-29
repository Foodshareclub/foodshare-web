/**
 * Email queue processing loop (extracted verbatim from the queue.ts
 * monolith; preserved from api-v1-email-queue).
 *
 * Claims a batch atomically, sends each row through the provider chain, and
 * writes back sent/failed/released outcomes.
 */

import { AppError, ServerError } from "../../../_shared/errors.ts";
import { logger } from "../../../_shared/logger.ts";
import {
  type EmailProviderName,
  type EmailType,
  getEmailService,
} from "../../../_shared/email/index.ts";
import { getServiceRoleClient, type ProcessResult, type QueuedEmail } from "../utils.ts";
import { buildEmailContent } from "./content.ts";
import { getErrorCode, isHardBounce } from "./classification.ts";
import { MAX_ATTEMPTS, STALE_CLAIM_SECONDS } from "./constants.ts";

// =============================================================================
// Queue Processing (preserved from api-v1-email-queue)
// =============================================================================

export async function processEmailQueue(
  _requestId: string,
  batchSize: number,
  dryRun: boolean,
  provider?: string,
): Promise<ProcessResult> {
  const supabase = getServiceRoleClient();

  // `claim_email_queue` claims atomically: it marks each row `processing` in
  // the same transaction that selects it.
  //
  // The function this replaces, `get_pending_emails_for_processing`, was
  // `LANGUAGE sql`, so its `FOR UPDATE SKIP LOCKED` locks were released when
  // the statement returned — before the provider call below, which is two
  // more transactions later. Two triggers could therefore read the same
  // `queued` rows and both send them. See
  // supabase/migrations/20260929000000_atomic_email_claim_for_deno.sql.
  //
  // A `dryRun` still claims, deliberately. It has to: a preview that leaves
  // the rows claimable would be reading the queue as it will be after the next
  // real trigger has taken it, and the report would describe work this run
  // then competes with rather than observes. The rows are released at the
  // end of the loop, which puts them back in `queued` and restores the
  // attempt count — so a dry run is invisible to the queue afterwards.
  const { data: pendingEmails, error: fetchError } = await supabase.rpc(
    "claim_email_queue",
    {
      p_batch_size: batchSize,
      p_max_attempts: MAX_ATTEMPTS,
      p_stale_after_seconds: STALE_CLAIM_SECONDS,
    },
  );

  if (fetchError) {
    throw new AppError(
      `Failed to claim pending emails: ${fetchError.message}`,
      "QUEUE_FETCH_FAILED",
      500,
    );
  }

  if (!pendingEmails || pendingEmails.length === 0) {
    return { processed: 0, sent: 0, failed: 0, skipped: 0, durationMs: 0 };
  }

  // The claim RPC is not in the local catalog, so its rows arrive untyped.
  // This cast is the single trust boundary: everything downstream is
  // checked against `QueuedEmail` (sendEmailWithProvider re-validates the
  // recipient before any provider call).
  const emails = pendingEmails as unknown as QueuedEmail[];
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const errors: string[] = [];
  const toRelease: string[] = [];

  const emailService = getEmailService();

  // Every claimed row is now `processing`, so every path through this loop
  // owes the queue an outcome: a send, a recorded failure, or a release. The
  // three `continue` paths below each used to leave the row `queued`, which
  // was harmless while the claim did not mark anything and is a permanent
  // strand now. `toRelease` collects them and is flushed after the loop, so
  // one call handles a dry run of a hundred rows.
  for (const email of emails) {
    if (dryRun) {
      logger.info("Dry run: would send email", {
        deliveryId: email.id,
        userId: email.user_id,
        emailType: email.email_type,
        recipient: email.user_email,
      });
      skipped++;
      toRelease.push(email.id);
      continue;
    }

    if (!email.user_email) {
      // Permanent, not a release. The claim now resolves the recipient with a
      // LEFT join, so this row reached the loop at all; a profile with no
      // address will not acquire one, and leaving it queued retried it on
      // every pass forever. Recorded so the backlog is visible.
      logger.warn("Email permanently undeliverable: no recipient address", {
        deliveryId: email.id,
        userId: email.user_id,
      });
      await supabase.rpc("mark_email_as_failed", {
        p_delivery_id: email.id,
        p_error_code: "NO_RECIPIENT",
        p_error_message: "profile has no email address",
        p_should_retry: false,
      });
      failed++;
      errors.push(`${email.id}: no recipient address`);
      continue;
    }

    try {
      const emailContent = await buildEmailContent(supabase, email);

      if (!emailContent) {
        // Released rather than failed. `buildEmailContent` returns null both
        // when a template is genuinely absent and when the read errored, and
        // treating a transient read error as permanent would destroy a real
        // email. The log is the signal for a genuinely missing template;
        // `buildEmailContent` logs the slug itself.
        logger.warn("Could not build content; releasing for retry", {
          deliveryId: email.id,
          emailType: email.email_type,
          templateSlug: email.template_slug,
        });
        skipped++;
        toRelease.push(email.id);
        continue;
      }

      const params = {
        to: email.user_email,
        subject: emailContent.subject,
        html: emailContent.html,
        text: emailContent.text,
        replyTo: emailContent.replyTo,
        tags: [email.email_type, email.template_slug || "default"].filter(
          Boolean,
        ) as string[],
      };

      // `provider` was accepted by the schema and applied to the claim, which
      // ignored it, so an operator asking for one provider silently got
      // whichever the chain picked. It is honoured here.
      const result = provider
        ? await emailService.sendEmailWithProvider(
          params,
          provider as EmailProviderName,
        )
        : await emailService.sendEmail(params, email.email_type as EmailType);

      if (result.success && result.messageId) {
        await supabase.rpc("mark_email_as_sent", {
          p_delivery_id: email.id,
          p_provider: result.provider || "unknown",
          p_message_id: result.messageId,
        });
        sent++;
      } else {
        throw new ServerError(result.error || "Unknown send error");
      }
    } catch (error) {
      const errorMessage = (error as Error).message;
      const shouldRetry = !isHardBounce(errorMessage);

      await supabase.rpc("mark_email_as_failed", {
        p_delivery_id: email.id,
        p_error_code: getErrorCode(errorMessage),
        p_error_message: errorMessage.slice(0, 500),
        p_should_retry: shouldRetry,
      });

      failed++;
      errors.push(`${email.id}: ${errorMessage}`);

      logger.warn("Email send failed", {
        deliveryId: email.id,
        error: errorMessage,
        retryCount: email.retry_count,
        willRetry: shouldRetry && email.retry_count < MAX_ATTEMPTS,
      });
    }
  }

  if (toRelease.length > 0) {
    const { error: releaseError } = await supabase.rpc("release_email_claims", {
      p_ids: toRelease,
    });
    if (releaseError) {
      // Not fatal: the stale window returns them, so the cost is a delay
      // rather than a lost email. Logged loudly because a persistent failure
      // here means every dry run strands its batch for 15 minutes.
      logger.error("Failed to release email claims; they return after the stale window", {
        count: toRelease.length,
        error: releaseError.message,
      });
    }
  }

  return {
    processed: emails.length,
    sent,
    failed,
    skipped,
    durationMs: 0,
    errors: errors.length > 0 ? errors.slice(0, 10) : undefined,
  };
}
