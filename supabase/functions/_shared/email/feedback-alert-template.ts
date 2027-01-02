import { BRAND, buildEmail, highlightBox } from "./template-components.ts";

// ============================================================================
// Template: Feedback Alert (Admin)
// ============================================================================

export interface FeedbackAlertParams {
  feedbackId: string;
  feedbackType: string;
  feedbackEmoji?: string;
  subject: string;
  submitterName: string;
  submitterEmail: string;
  message: string;
  timestamp?: string;
}

export function feedbackAlertTemplate(
  params: FeedbackAlertParams,
): { subject: string; html: string } {
  const emoji = params.feedbackEmoji || "📩";
  const timestamp = params.timestamp || new Date().toISOString();

  const feedbackBox = `
    <p style="margin: 0 0 12px; font-size: 15px; color: ${BRAND.textSecondary};"><strong style="color: ${BRAND.textPrimary};">Type:</strong> ${emoji} ${params.feedbackType}</p>
    <p style="margin: 0 0 12px; font-size: 15px; color: ${BRAND.textSecondary};"><strong style="color: ${BRAND.textPrimary};">Subject:</strong> ${params.subject}</p>
    <p style="margin: 0 0 12px; font-size: 15px; color: ${BRAND.textSecondary};"><strong style="color: ${BRAND.textPrimary};">From:</strong> ${params.submitterName} (<a href="mailto:${params.submitterEmail}" style="color: ${BRAND.primaryColor};">${params.submitterEmail}</a>)</p>
    <p style="margin: 0 0 16px; font-size: 15px; color: ${BRAND.textSecondary};"><strong style="color: ${BRAND.textPrimary};">Submitted:</strong> ${timestamp}</p>
    <hr style="border: none; border-top: 1px solid #ddd; margin: 16px 0;">
    <p style="margin: 0; font-size: 15px; line-height: 1.7; color: ${BRAND.textSecondary}; white-space: pre-wrap;">${params.message}</p>
  `;

  const content = `
    <p style="margin: 0 0 20px; font-size: 17px; line-height: 1.7; color: ${BRAND.textPrimary};">New feedback has been submitted:</p>
    ${highlightBox(feedbackBox)}
    <p style="margin: 0; font-size: 13px; color: ${BRAND.textLight};">Feedback ID: ${params.feedbackId}</p>
  `;

  return {
    subject: `${emoji} New Feedback: ${params.subject}`,
    html: buildEmail({
      title: "New Feedback Received",
      subtitle: `${params.feedbackType} feedback from ${params.submitterName}`,
      content,
      cta: {
        text: "View in Dashboard",
        url: `https://${
          Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
          "foodshare.club"
        }/admin/feedback`,
        emoji: "📋",
      },
      footer: { minimal: true, showSocialLinks: false },
    }),
  };
}
