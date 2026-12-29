/**
 * Automation drip queue processing (extracted verbatim from the queue.ts
 * monolith; merged from process-automation-queue).
 *
 * Resolves an automation step's content and processes one claimed row:
 * send, permanent failure, or release — every path owes the queue an
 * outcome.
 */

import { logger } from "../../../_shared/logger.ts";
import { type EmailType, getEmailService } from "../../../_shared/email/index.ts";
import { type AutomationQueueItem, getServiceRoleClient } from "../utils.ts";
import { isHardBounce } from "./classification.ts";

// =============================================================================
// Automation Queue Processing (merged from process-automation-queue)
// =============================================================================

/**
 * The outcome of resolving an automation step's content.
 *
 * The two failure reasons are not interchangeable: a profile with no address
 * will not acquire one, so retrying spends the budget on an email that will
 * never be delivered, while a template that is missing today may exist by
 * the next tick. The distinction is what lets the processor choose between
 * a permanent failure and a release.
 */
type AutomationContent =
  | { ok: true; content: { subject: string; html: string; to: string } }
  | { ok: false; reason: "no_recipient" | "no_content" };

/**
 * Resolve an automation step's content.
 *
 * Exported for tests because the two failure reasons decide, per row,
 * whether the queue gives up or retries: a profile with no address will
 * not acquire one, so retrying spends the budget on an email that will
 * never be delivered, while a template missing today may exist by the
 * next tick. Getting that distinction wrong in either direction either
 * abandons a deliverable email or burns the whole retry budget — the same
 * reasoning as `isHardBounce`.
 */
export async function resolveAutomationEmailContent(
  supabase: ReturnType<typeof getServiceRoleClient>,
  emailData: AutomationQueueItem["email_data"],
  profileId: string,
): Promise<AutomationContent> {
  const { data: profile } = await supabase
    .from("profiles")
    .select("email,first_name,nickname")
    .eq("id", profileId)
    .single();

  if (!profile?.email) {
    return { ok: false, reason: "no_recipient" };
  }

  const name = profile.first_name || profile.nickname || "there";

  if (emailData.template_slug) {
    const { data: template } = await supabase
      .from("email_templates")
      .select("subject,html_content")
      .eq("slug", emailData.template_slug)
      .eq("is_active", true)
      .single();

    if (template) {
      return {
        ok: true,
        content: {
          subject: template.subject.replace(/\{\{name\}\}/g, name),
          html: template.html_content
            .replace(/\{\{name\}\}/g, name)
            .replace(/\{\{email\}\}/g, profile.email),
          to: profile.email,
        },
      };
    }
  }

  if (emailData.subject && emailData.html) {
    return {
      ok: true,
      content: {
        subject: emailData.subject.replace(/\{\{name\}\}/g, name),
        html: emailData.html
          .replace(/\{\{name\}\}/g, name)
          .replace(/\{\{email\}\}/g, profile.email),
        to: profile.email,
      },
    };
  }

  return { ok: false, reason: "no_content" };
}

/**
 * Process one claimed automation row.
 *
 * The caller has already claimed the batch through `claim_automation_queue`,
 * so every row arrives `processing` and every path through this function
 * owes the queue an outcome: a send, a recorded failure, or a release. The
 * three write-backs are scoped to `processing` in the database, so a late
 * or duplicate call cannot overwrite a delivery.
 */
export async function processAutomationQueueItem(
  supabase: ReturnType<typeof getServiceRoleClient>,
  item: AutomationQueueItem,
  dryRun: boolean,
): Promise<
  {
    id: string;
    success: boolean;
    provider?: string;
    error?: string;
    latencyMs: number;
  }
> {
  const startTime = performance.now();

  try {
    const resolved = await resolveAutomationEmailContent(
      supabase,
      item.email_data,
      item.profile_id,
    );

    if (!resolved.ok) {
      if (!dryRun) {
        if (resolved.reason === "no_recipient") {
          // Permanent: a profile with no address will not acquire one.
          await supabase.rpc("fail_automation_attempts", {
            p_ids: [item.id],
            p_error_message: "profile has no email address",
            p_should_retry: false,
          });
        } else {
          // Released rather than failed: the template may be created after
          // this flow was enrolled, and a permanent failure here would
          // destroy a real email. The log is the signal for a genuinely
          // missing template.
          logger.warn("Could not resolve automation content; releasing for retry", {
            queueId: item.id,
            templateSlug: item.email_data.template_slug,
          });
          await supabase.rpc("release_automation_claims", {
            p_ids: [item.id],
            p_error_message: "could not resolve email content",
          });
        }
      }
      return {
        id: item.id,
        success: false,
        error: resolved.reason === "no_recipient"
          ? "profile has no email address"
          : "could not resolve email content",
        latencyMs: Math.round(performance.now() - startTime),
      };
    }

    if (dryRun) {
      return {
        id: item.id,
        success: true,
        provider: "dry_run",
        latencyMs: Math.round(performance.now() - startTime),
      };
    }

    const emailService = getEmailService();
    const result = await emailService.sendEmail(
      {
        to: resolved.content.to,
        subject: resolved.content.subject,
        html: resolved.content.html,
      },
      "notification" as EmailType,
    );

    if (result.success && result.messageId) {
      const { error: markError } = await supabase.rpc(
        "mark_automation_email_sent",
        {
          p_queue_id: item.id,
          p_provider: result.provider || "unknown",
          p_message_id: result.messageId,
        },
      );

      if (markError) {
        // The email was delivered but the queue was not told. Releasing the
        // row would resend it on the next tick; leaving it `processing`
        // means the stale window recovers it — the same duplicate either
        // way, but the failure is visible rather than silent, and the row
        // is not lost. Logged loudly because a persistent failure here
        // means every send strands its row.
        logger.error(
          "Failed to record automation send; the row returns after the stale window",
          {
            queueId: item.id,
            error: markError.message,
          },
        );
      }

      return {
        id: item.id,
        success: true,
        provider: result.provider,
        latencyMs: Math.round(performance.now() - startTime),
      };
    }

    const errorMessage = result.error || "Unknown error";

    if (isHardBounce(errorMessage)) {
      // Permanent: retrying spends the budget on an address that will
      // never accept mail.
      await supabase.rpc("fail_automation_attempts", {
        p_ids: [item.id],
        p_error_message: errorMessage.slice(0, 500),
        p_should_retry: false,
      });
    } else {
      // Retryable until the row's own max_attempts, which the database
      // decides — the old code hardcoded 3 and ignored the column.
      await supabase.rpc("release_automation_claims", {
        p_ids: [item.id],
        p_error_message: errorMessage.slice(0, 500),
      });
    }

    return {
      id: item.id,
      success: false,
      error: errorMessage,
      latencyMs: Math.round(performance.now() - startTime),
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    if (!dryRun) {
      await supabase.rpc("release_automation_claims", {
        p_ids: [item.id],
        p_error_message: errorMessage.slice(0, 500),
      });
    }
    return {
      id: item.id,
      success: false,
      error: errorMessage,
      latencyMs: Math.round(performance.now() - startTime),
    };
  }
}
