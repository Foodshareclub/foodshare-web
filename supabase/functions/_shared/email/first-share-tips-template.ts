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
// Template: First Share Tips
// ============================================================================

export interface FirstShareTipsParams {
  name: string;
}

export function firstShareTipsTemplate(
  params: FirstShareTipsParams,
): { subject: string; html: string } {
  const tips: BulletItem[] = [
    {
      emoji: "📷",
      title: "Add Clear Photos",
      description: "Good photos get 5x more interest",
      color: BRAND.primaryColor,
    },
    {
      emoji: "📝",
      title: "Be Descriptive",
      description: "Include quantity, expiry dates, and dietary info",
      color: BRAND.accentTeal,
    },
    {
      emoji: "📍",
      title: "Set Pickup Details",
      description: "Clear time and location help coordination",
      color: BRAND.accentOrange,
    },
    {
      emoji: "⚡",
      title: "Respond Quickly",
      description: "Fast responses lead to successful pickups",
      color: BRAND.accentPurple,
    },
  ];

  const content = `
    ${greeting(params.name)}
    ${
    paragraph(
      "Ready to make your first food share? Here are some tips to make it a great experience:",
    )
  }
    <p style="margin: 0 0 16px; font-size: 16px; line-height: 1.7; color: ${BRAND.textSecondary};"><strong>📸 Creating a Great Listing:</strong></p>
    ${bulletList(tips)}
    ${
    infoBox(
      "Pro Tip",
      "Start with items that are still fresh but you can't use in time. Produce, bread, and leftovers are popular first shares!",
      "🌟",
    )
  }
  `;

  return {
    subject: "Tips for your first FoodShare 🍎",
    html: buildEmail({
      title: "Ready to Share? 🍎",
      subtitle: "Tips for a successful first share",
      content,
      cta: {
        text: "Create Your First Share",
        url: `https://${
          Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
          "foodshare.club"
        }/new`,
        emoji: "🍎",
      },
    }),
  };
}
