"use server";

import { trackEvent } from "@/app/actions/analytics";
import { CONTACT_EMAIL } from "@/lib/contact";
import { createUnifiedEmailService } from "@/lib/email/unified-service";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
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
                <a href="${inviteUrl}" 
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
          from: { email: CONTACT_EMAIL, name: "FoodShare" },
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

    return successVoid();
  } catch (error) {
    console.error("Failed to send invitations:", error);
    return serverActionError("Failed to send invitations", "UNKNOWN_ERROR");
  }
}
