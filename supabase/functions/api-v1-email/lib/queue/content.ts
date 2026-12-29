/**
 * Email content building (extracted verbatim from the queue.ts monolith).
 *
 * Builds the subject/html/text for every queued email: newsletter campaigns,
 * templates, digests, and generic notifications.
 */

import { logger } from "../../../_shared/logger.ts";
import { escapeHtml, getServiceRoleClient, type QueuedEmail } from "../utils.ts";

// =============================================================================
// Email Content Building (preserved from api-v1-email-queue)
// =============================================================================

export async function buildEmailContent(
  supabase: ReturnType<typeof getServiceRoleClient>,
  email: QueuedEmail,
): Promise<
  {
    subject: string;
    html: string;
    text?: string;
    replyTo?: string;
  } | null
> {
  // Newsletter emails with a campaign.
  //
  // `plain_text_content`, not `text_content`: that is the column this table
  // has. Selecting `text_content` raised a column error for every newsletter
  // campaign, and the caller treated the failed read as "content could not be
  // built" — released for retry, forever, with a log line rather than a
  // failure. The Rust port in `fs-db` selects the right column; this Deno
  // copy never got the fix.
  if (email.email_type === "newsletter" && email.campaign_id) {
    const { data: campaign, error: campaignError } = await supabase
      .from("newsletter_campaigns")
      .select("id, subject, html_content, plain_text_content")
      .eq("id", email.campaign_id)
      .single();

    if (campaignError || !campaign) {
      // A campaign row missing for the same reason a template can be: it may
      // be created after this flow has enrolled the user, or it was deleted.
      // The log is the signal.
      logger.warn("Campaign not found; releasing for retry", {
        campaignId: email.campaign_id,
        error: campaignError?.message,
      });
      return null;
    }

    if (!campaign.html_content) {
      // `html_content` is nullable in the schema and the provider needs HTML.
      // Release for retry (the same contract as a missing campaign) instead
      // of throwing in the personalizer — which the send loop would record
      // as a failure and burn the whole retry budget on.
      logger.warn("Campaign has no HTML content; releasing for retry", {
        campaignId: email.campaign_id,
      });
      return null;
    }

    const personalizedHtml = personalizeContent(
      campaign.html_content,
      email.user_first_name,
      email.user_email,
    );
    const personalizedText = campaign.plain_text_content
      ? personalizeContent(
        campaign.plain_text_content,
        email.user_first_name,
        email.user_email,
      )
      : undefined;

    return {
      subject: campaign.subject,
      html: personalizedHtml,
      text: personalizedText,
    };
  }

  // Template-based emails
  if (email.template_slug) {
    const { data: template, error } = await supabase
      .from("email_templates")
      .select("subject,html_content,text_content")
      .eq("slug", email.template_slug)
      .single();

    if (error || !template) {
      logger.warn("Template not found, using fallback", {
        templateSlug: email.template_slug,
      });
    } else {
      const personalizedHtml = personalizeContent(
        template.html_content,
        email.user_first_name,
        email.user_email,
      );

      return {
        subject: template.subject,
        html: personalizedHtml,
        text: template.text_content ?? undefined,
      };
    }
  }

  // Digest emails
  if (email.email_type === "digest") {
    const metadata = email.metadata || {};
    const frequency = (metadata.frequency as string) || "daily";
    const itemCount = (metadata.itemCount as string) || "0";

    return {
      subject: `Your ${frequency} digest - ${itemCount} new notifications`,
      html: buildDigestHtml(email.user_first_name, metadata),
      text: buildDigestText(email.user_first_name, metadata),
    };
  }

  // Generic notification email
  const title = (email.metadata?.title as string) || "New notification";
  const body = (email.metadata?.body as string) || "";

  return {
    subject: title,
    html: buildGenericHtml(email.user_first_name, title, body),
    text: body,
  };
}

// =============================================================================
// Content Helpers
// =============================================================================

function personalizeContent(
  content: string,
  firstName: string | null,
  email: string,
): string {
  return content
    .replace(/\{\{first_name\}\}/gi, firstName || "there")
    .replace(/\{\{name\}\}/gi, firstName || "there")
    .replace(/\{\{email\}\}/gi, email);
}

function buildGenericHtml(
  firstName: string | null,
  title: string,
  body: string,
): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: #f8f9fa; border-radius: 8px; padding: 30px; margin-bottom: 20px;">
    <h1 style="margin: 0 0 20px; color: #1a1a1a; font-size: 24px;">${escapeHtml(title)}</h1>
    <p style="margin: 0 0 15px;">Hi ${escapeHtml(firstName || "there")},</p>
    <p style="margin: 0;">${escapeHtml(body)}</p>
  </div>
  <p style="color: #666; font-size: 14px; text-align: center;">
    <a href="https://foodshare.app" style="color: #10b981;">FoodShare</a>
  </p>
</body>
</html>`;
}

function buildDigestHtml(
  firstName: string | null,
  metadata: Record<string, unknown>,
): string {
  const items = (metadata.items as Array<{ title?: string; body?: string }>) ||
    [];
  const frequency = (metadata.frequency as string) || "daily";

  const itemsHtml = items
    .slice(0, 10)
    .map(
      (item) => `
    <li style="margin-bottom: 10px;">
      <strong>${escapeHtml(item.title || "Notification")}</strong>
      ${item.body ? `<br><span style="color: #666;">${escapeHtml(item.body)}</span>` : ""}
    </li>
  `,
    )
    .join("");

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Your ${frequency} digest</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: #f8f9fa; border-radius: 8px; padding: 30px;">
    <h1 style="margin: 0 0 20px; color: #1a1a1a; font-size: 24px;">Your ${
    escapeHtml(frequency)
  } digest</h1>
    <p style="margin: 0 0 20px;">Hi ${escapeHtml(firstName || "there")}, here's what you missed:</p>
    <ul style="padding-left: 20px; margin: 0;">
      ${itemsHtml}
    </ul>
    ${
    items.length > 10
      ? `<p style="margin: 15px 0 0; color: #666;">...and ${items.length - 10} more</p>`
      : ""
  }
  </div>
  <p style="color: #666; font-size: 14px; text-align: center; margin-top: 20px;">
    <a href="https://foodshare.app" style="color: #10b981;">Open FoodShare</a>
  </p>
</body>
</html>`;
}

function buildDigestText(
  firstName: string | null,
  metadata: Record<string, unknown>,
): string {
  const items = (metadata.items as Array<{ title?: string; body?: string }>) ||
    [];
  const frequency = (metadata.frequency as string) || "daily";

  const itemsText = items
    .slice(0, 10)
    .map((item) => `- ${item.title || "Notification"}${item.body ? `: ${item.body}` : ""}`)
    .join("\n");

  return `Your ${frequency} digest

Hi ${firstName || "there"}, here's what you missed:

${itemsText}
${items.length > 10 ? `\n...and ${items.length - 10} more` : ""}

Open FoodShare: https://foodshare.app`;
}
