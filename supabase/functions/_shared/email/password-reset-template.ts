import {
  BRAND,
  buildEmail,
  disclaimerBox,
  greeting,
  infoBox,
  paragraph,
} from "./template-components.ts";

// ============================================================================
// Template: Password Reset
// ============================================================================

export interface PasswordResetParams {
  name: string;
  resetUrl: string;
  expiresIn?: string;
}

export function passwordResetTemplate(
  params: PasswordResetParams,
): { subject: string; html: string } {
  const expiresIn = params.expiresIn || "1 hour";

  const content = `
    ${greeting(params.name, "")}
    ${
    paragraph(
      "We received a request to reset your password. Click the button below to create a new password:",
    )
  }
    ${
    infoBox(
      "Time Sensitive",
      `This link will expire in <strong>${expiresIn}</strong>. If you didn't request this, you can safely ignore this email.`,
      "⏰",
    )
  }
    ${
    disclaimerBox(
      `<strong style="color: ${BRAND.textMuted};">Didn't request this?</strong><br>If you didn't request a password reset, your account is still secure. No action is needed.`,
    )
  }
  `;

  return {
    subject: "Reset your FoodShare password 🔐",
    html: buildEmail({
      title: "Reset Your Password 🔐",
      subtitle: "Let's get you back into your account",
      content,
      cta: { text: "Reset Password", url: params.resetUrl, emoji: "🔑" },
    }),
  };
}
