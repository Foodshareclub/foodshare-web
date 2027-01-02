import { BRAND, buildEmail, disclaimerBox, infoBox, paragraph } from "./template-components.ts";

// ============================================================================
// Template: Email Verification
// ============================================================================

export interface EmailVerificationParams {
  verifyUrl: string;
}

export function emailVerificationTemplate(
  params: EmailVerificationParams,
): { subject: string; html: string } {
  const content = `
    <p style="margin: 0 0 20px; font-size: 17px; line-height: 1.7; color: ${BRAND.textPrimary};">Thanks for signing up for <strong style="color: ${BRAND.primaryColor};">FoodShare</strong>! 🥗</p>
    ${
    paragraph(
      "We're excited to have you join our community dedicated to reducing food waste and sharing delicious meals. To complete your registration and start making a difference, please confirm your email address below:",
    )
  }
    ${
    infoBox(
      "What happens next?",
      "Once confirmed, your email will be uniquely associated with your account, and you'll gain full access to share and discover food in your community.",
      "✨",
    )
  }
    ${
    disclaimerBox(
      `<strong style="color: ${BRAND.textMuted};">Didn't sign up?</strong><br>If you didn't register with FoodShare, you can safely ignore this email.`,
    )
  }
  `;

  return {
    subject: "Confirm your email to join FoodShare! ✉️",
    html: buildEmail({
      title: "Welcome to FoodShare! 🎉",
      subtitle: "Let's confirm your email to get started",
      content,
      cta: { text: "Confirm Your Email", url: params.verifyUrl, emoji: "✓" },
    }),
  };
}
