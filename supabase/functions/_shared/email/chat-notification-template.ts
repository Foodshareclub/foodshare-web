import { BRAND, buildEmail, greeting, highlightBox, paragraph } from "./template-components.ts";

// ============================================================================
// Template: Chat Notification
// ============================================================================

export interface ChatNotificationParams {
  recipientName: string;
  senderName: string;
  messagePreview: string;
  chatUrl: string;
}

export function chatNotificationTemplate(
  params: ChatNotificationParams,
): { subject: string; html: string } {
  const preview = params.messagePreview.length > 100
    ? params.messagePreview.substring(0, 100) + "..."
    : params.messagePreview;

  const content = `
    ${greeting(params.recipientName)}
    ${
    paragraph(
      `You have a new message from <strong style="color: ${BRAND.primaryColor};">${params.senderName}</strong>:`,
    )
  }
    ${
    highlightBox(
      `<p style="margin: 0; font-size: 16px; line-height: 1.7; color: ${BRAND.textSecondary}; font-style: italic;">"${preview}"</p>`,
    )
  }
    ${paragraph("Reply now to continue the conversation! 💬", "0")}
  `;

  return {
    subject: `💬 New message from ${params.senderName}`,
    html: buildEmail({
      title: "You've Got a Message! 💬",
      subtitle: `${params.senderName} sent you a message`,
      content,
      cta: { text: "Reply Now", url: params.chatUrl, emoji: "💬" },
    }),
  };
}
