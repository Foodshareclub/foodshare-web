"use server";

import { trackEvent } from "@/app/actions/analytics";
import { createUnifiedEmailService } from "@/lib/email/unified-service";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { MemorySlidingWindowLimiter } from "@/lib/security/localRateLimit";
import { createClient } from "@/lib/supabase/server";

// Per-user invitation budget: at most 20 calls per 60s window. Production
// runs one web instance, so the in-process limiter is authoritative.
const invitationRateLimiter = new MemorySlidingWindowLimiter({ limit: 20, windowMs: 60_000 });

const MAX_INVITATION_RECIPIENTS = 20;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Send invitations to collaborators
 */
export async function sendInvitations(emails: string[]): Promise<ServerActionResult<void>> {
  try {
    const supabase = await createClient();

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return serverActionError("You must be logged in to send invitations", "UNAUTHORIZED");
    }

    // Validate emails
    const validEmails = emails.filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (validEmails.length === 0) {
      return serverActionError("No valid emails provided", "VALIDATION_ERROR");
    }

    // Dedupe exact addresses (first occurrence wins), then cap the deduped
    // list so one call cannot fan out without bound.
    const dedupedEmails = [...new Set(validEmails)];
    if (dedupedEmails.length > MAX_INVITATION_RECIPIENTS) {
      return serverActionError("Too many emails provided", "VALIDATION_ERROR");
    }

    const limitResult = invitationRateLimiter.check(`invitation:${user.id}`);
    if (!limitResult.success) {
      return serverActionError("Too many invitation attempts. Please wait a moment and try again.", "RATE_LIMIT");
    }

    const emailService = await createUnifiedEmailService();
    const fromName = user.user_metadata?.first_name || "A FoodShare User";

    // Invite referral link (card t_b4ba9978, salvaged onto the landed
    // t_40ec8d13 design): mint the inviter's referral code server-side via
    // mint_referral_code() (SECURITY DEFINER, caller = auth.uid(), lazy
    // once-per-user) and carry it on the invite link as ?ref=<code>. The
    // global ReferralCapture + attribute_referral RPC attribute the invitee
    // on signup. Best-effort: a failed mint sends the plain link.
    let refCode: string | null = null;
    try {
      const { data, error: mintError } = await supabase.rpc("mint_referral_code");
      if (!mintError && typeof data === "string" && data.length > 0) refCode = data;
    } catch {
      // Referral code is optional — never block the invitation.
    }
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://foodshare.club";
    const inviteUrl = refCode ? `${appUrl}/?ref=${encodeURIComponent(refCode)}` : appUrl;

    const promises = dedupedEmails.map((email) =>
      emailService.sendEmail({
        content: {
          subject: `${fromName.replace(/[\r\n]+/g, " ")} invited you to join FoodShare`,
          html: `
            <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
              <h2>You've been invited!</h2>
              <p>Your colleague ${escapeHtml(fromName)} (${escapeHtml(user.email ?? "")}) has invited you to join FoodShare.</p>
              <p>FoodShare helps teams share food and reduce waste.</p>
              <div style="margin: 30px 0;">
                <a href="${escapeHtml(inviteUrl)}" 
                   style="background-color: #2F855A; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
                  Join FoodShare
                </a>
              </div>
              <p style="color: #718096; font-size: 14px;">
                You received this email because ${escapeHtml(user.email ?? "")} invited you.
              </p>
            </div>
          `,
        },
        options: {
          to: { email },
          // UnifiedEmailService will use default FROM if not specified, but we can override if needed
          // We rely on the service to handle the 'from' address correctly
          from: { email: "contact@foodshare.club", name: "FoodShare" },
        },
        emailType: "announcement",
      }),
    );

    const results = await Promise.allSettled(promises);
    const deliveredEmails: string[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled" && result.value.success !== false) {
        deliveredEmails.push(dedupedEmails[index]);
      }
    });
    if (deliveredEmails.length === 0) {
      return serverActionError("Failed to send invitations", "UNKNOWN_ERROR");
    }

    // Track analytics event (best-effort: a tracking failure must not fail
    // an envelope whose emails already went out).
    try {
      await trackEvent("Invitation Sent", {
        count: deliveredEmails.length,
        recipients: deliveredEmails,
      });
    } catch {
      // Analytics is optional — never block the invitation.
    }

    return successVoid();
  } catch (error) {
    console.error("Failed to send invitations:", error);
    return serverActionError("Failed to send invitations", "UNKNOWN_ERROR");
  }
}
