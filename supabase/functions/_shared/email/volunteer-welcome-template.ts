import {
  BRAND,
  buildEmail,
  type BulletItem,
  bulletList,
  greeting,
  infoBox,
  paragraph,
} from "./template-components.ts";

// ============================================================================
// Template: Volunteer Welcome
// ============================================================================

export interface VolunteerWelcomeParams {
  name: string;
}

export function volunteerWelcomeTemplate(
  params: VolunteerWelcomeParams,
): { subject: string; html: string } {
  const features: BulletItem[] = [
    {
      emoji: "📦",
      title: "Coordinate Pickups",
      description: "Help connect donors with recipients",
      color: BRAND.primaryColor,
    },
    {
      emoji: "🏪",
      title: "Manage Community Fridges",
      description: "Keep local fridges stocked and clean",
      color: BRAND.accentTeal,
    },
    {
      emoji: "📣",
      title: "Spread the Word",
      description: "Help grow our community",
      color: BRAND.accentOrange,
    },
    {
      emoji: "📊",
      title: "Track Impact",
      description: "See your contributions in real-time",
      color: BRAND.accentPurple,
    },
  ];

  const content = `
    ${greeting(params.name)}
    ${
    paragraph(
      `Thank you for joining the <strong style="color: ${BRAND.primaryColor};">FoodShare Volunteer Program</strong>! Your dedication helps make our community stronger.`,
    )
  }
    <p style="margin: 0 0 16px; font-size: 16px; line-height: 1.7; color: ${BRAND.textSecondary};"><strong>🌟 As a volunteer, you can:</strong></p>
    ${bulletList(features)}
    ${
    infoBox(
      "Your Impact Starts Now",
      "Every volunteer hour helps reduce food waste and feeds families in need. Thank you for being part of the solution!",
      "💪",
    )
  }
  `;

  return {
    subject: "Welcome to the FoodShare Volunteer Team! 🌟",
    html: buildEmail({
      title: "Welcome, Volunteer! 🙌",
      subtitle: "You're joining an amazing team",
      content,
      cta: {
        text: "Start Volunteering",
        url: `https://${
          Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
          "foodshare.club"
        }/volunteer/dashboard`,
        emoji: "🚀",
      },
    }),
  };
}
