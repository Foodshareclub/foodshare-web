"use server";

import { trackEvent } from "@/app/actions/analytics";
import { createUnifiedEmailService } from "@/lib/email/unified-service";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import {
  inviteeEmailFingerprint,
  recordReferralEvent,
  referralCodeForUserId,
  REFERRAL_EVENT_INVITE_SENT,
} from "@/lib/referral";
import { createClient } from "@/lib/supabase/server";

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

    // Referral attribution (t_b4ba9978): deterministic PII-free code from
    // the inviter's id; carried on the invite link and recorded per send.
    const refCode = referralCodeForUserId(user.id);

    const emailService = await createUnifiedEmailService();
    const fromName = user.user_metadata?.first_name || "A FoodShare User";

    const promises = validEmails.map((email) =>
      emailService.sendEmail({
        content: {
          subject: `${fromName} invited you to join FoodShare`,
          html: `
            <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
              <h2>You've been invited!</h2>
              <p>Your colleague ${fromName} (${user.email}) has invited you to join FoodShare.</p>
              <p>FoodShare helps teams share food and reduce waste.</p>
              <div style="margin: 30px 0;">
                <a href="${process.env.NEXT_PUBLIC_APP_URL || "https://foodshare.club"}/ref/${refCode}" 
                   style="background-color: #2F855A; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
                  Join FoodShare
                </a>
              </div>
              <p style="color: #718096; font-size: 14px;">
                You received this email because ${user.email} invited you.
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

    await Promise.allSettled(promises);

    // Track analytics event
    await trackEvent("Invitation Sent", {
      count: validEmails.length,
      recipients: validEmails,
    });

    // Referral funnel: one invite_sent event per invitee, best-effort
    // (never blocks or fails the send path). Invitee identity is an
    // 8-hex SHA-256 prefix — dedupe-able, not identifying.
    await Promise.all(
      validEmails.map((email) =>
        recordReferralEvent(supabase, user.id, REFERRAL_EVENT_INVITE_SENT, {
          ref_code: refCode,
          invitee: inviteeEmailFingerprint(email),
        }),
      ),
    );

    return successVoid();
  } catch (error) {
    console.error("Failed to send invitations:", error);
    return serverActionError("Failed to send invitations", "UNKNOWN_ERROR");
  }
}
