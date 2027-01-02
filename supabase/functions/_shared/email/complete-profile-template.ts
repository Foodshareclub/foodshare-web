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
// Template: Complete Profile
// ============================================================================

export interface CompleteProfileParams {
  name: string;
  completionPercent?: number;
}

export function completeProfileTemplate(
  params: CompleteProfileParams,
): { subject: string; html: string } {
  const percent = params.completionPercent || 50;

  const benefits: BulletItem[] = [
    {
      emoji: "🔍",
      title: "Get Found",
      description: "Neighbors can discover you more easily",
      color: BRAND.primaryColor,
    },
    {
      emoji: "🤝",
      title: "Build Trust",
      description: "People are more likely to connect with complete profiles",
      color: BRAND.accentTeal,
    },
    {
      emoji: "📍",
      title: "Get Matched",
      description: "Find food shares near your location",
      color: BRAND.accentOrange,
    },
  ];

  const content = `
    ${greeting(params.name)}
    ${
    paragraph(
      `Your FoodShare profile is <strong>${percent}%</strong> complete. Add a few more details to get the full experience!`,
    )
  }
    <p style="margin: 0 0 16px; font-size: 16px; line-height: 1.7; color: ${BRAND.textSecondary};"><strong>✅ A complete profile helps you:</strong></p>
    ${bulletList(benefits)}
    ${
    infoBox(
      "Quick Tip",
      "Adding a profile photo increases your chances of successful connections by 3x!",
      "💡",
    )
  }
  `;

  return {
    subject: "Complete your FoodShare profile 📝",
    html: buildEmail({
      title: "Almost There! 📝",
      subtitle: "Complete your profile to unlock all features",
      content,
      cta: {
        text: "Complete Profile",
        url: `https://${
          Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
          "foodshare.club"
        }/settings/profile`,
        emoji: "📝",
      },
    }),
  };
}
