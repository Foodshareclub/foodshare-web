import {
  BRAND,
  buildEmail,
  divider,
  greeting,
  paragraph,
  type StatItem,
  statsBar,
} from "./template-components.ts";

// ============================================================================
// Template: Reengagement
// ============================================================================

export interface ReengagementParams {
  name: string;
  daysSinceLastVisit: number;
  newListingsNearby?: number;
  mealsSavedCommunity?: number;
  newMembersNearby?: number;
  totalMembers?: number;
  unsubscribeUrl: string;
}

export function reengagementTemplate(
  params: ReengagementParams,
): { subject: string; html: string } {
  const newListings = params.newListingsNearby ?? 0;
  const mealsSaved = params.mealsSavedCommunity ?? 0;
  const newMembers = params.newMembersNearby ?? 0;

  // Only show stats that are meaningful (> 0)
  const stats: StatItem[] = [];

  if (newListings > 0) {
    stats.push({
      value: newListings,
      label: newListings === 1 ? "New listing near you" : "New listings near you",
      color: BRAND.primaryColor,
      hideIfZero: true,
    });
  }

  if (mealsSaved > 0) {
    stats.push({
      value: mealsSaved,
      label: "Meals saved locally",
      color: BRAND.accentTeal,
      hideIfZero: true,
    });
  }

  if (newMembers > 0) {
    stats.push({
      value: newMembers,
      label: newMembers === 1 ? "New neighbor joined" : "New neighbors joined",
      color: BRAND.accentPurple,
      hideIfZero: true,
    });
  }

  const hasActivity = stats.length > 0;

  // Different messaging based on whether there's local activity
  let mainMessage = "";
  let statsSection = "";
  let closingMessage = "";

  if (hasActivity) {
    mainMessage =
      `It's been <strong>${params.daysSinceLastVisit} days</strong> since we've seen you, and your community has been busy!`;
    statsSection = statsBar(stats);
    closingMessage =
      `Maybe you've finished a good book recently, or have some extra groceries you won't use in time? Why not pop back and see what's happening?`;
  } else {
    // No local activity - focus on encouraging them to be a pioneer
    mainMessage =
      `It's been <strong>${params.daysSinceLastVisit} days</strong> since we've seen you. We've missed you!`;
    statsSection =
      `<div style="margin: 24px 0; padding: 20px; background: linear-gradient(135deg, ${BRAND.bgSecondary} 0%, #fff5f7 100%); border-radius: ${BRAND.cardRadius}; text-align: center;">
  <p style="margin: 0 0 8px; font-size: 24px;">💚</p>
  <p style="margin: 0 0 4px; font-size: 16px; font-weight: 700; color: ${BRAND.textPrimary};">Your neighborhood needs you!</p>
  <p style="margin: 0; font-size: 14px; color: ${BRAND.textSecondary}; line-height: 1.5;">Be the one to kickstart food sharing in your area. One listing could inspire your whole community.</p>
</div>`;
    closingMessage =
      `Got something you're not using? A book you've finished, some extra groceries, or that thing in the cupboard you keep meaning to sort out? Someone nearby might love it!`;
  }

  const content = `
    ${greeting(params.name)}
    ${paragraph(mainMessage)}
    ${statsSection}
    ${paragraph(closingMessage)}
    ${divider()}
    ${
    paragraph(
      `One person's spare is another person's treasure. Why not make someone's day? 💚`,
      "0",
    )
  }
  `;

  return {
    subject: `Wanna make someone's day? 💚`,
    html: buildEmail({
      title: "We've Missed You! 💚",
      subtitle: hasActivity ? "Your neighbors have been busy" : "Come back and share something",
      content,
      cta: {
        text: hasActivity ? "See What's New" : "Share Something",
        url: hasActivity
          ? `https://${
            Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
            "foodshare.club"
          }/map`
          : `https://${
            Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
            "foodshare.club"
          }/new`,
        emoji: hasActivity ? "🗺️" : "🍎",
      },
      footer: {
        showUnsubscribe: true,
        unsubscribeUrl: params.unsubscribeUrl,
        showAppBadges: true,
        signOffMessage: "Happy sharing!",
      },
    }),
  };
}
