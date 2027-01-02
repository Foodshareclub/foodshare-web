import {
  BRAND,
  buildEmail,
  type BulletItem,
  bulletList,
  divider,
  greeting,
  growingCommunityBox,
  paragraph,
  type StatItem,
  statsBar,
} from "./template-components.ts";

// ============================================================================
// Template: Welcome
// ============================================================================

export interface WelcomeParams {
  name: string;
  nearbyMembers?: number;
  mealsSharedMonthly?: number;
  totalMembers?: number;
}

// Thresholds for showing different content
const NEARBY_THRESHOLD = 10; // Show "nearby" stats only if >= 10 members
const MEALS_THRESHOLD = 100; // Show meals stat only if >= 100

export function welcomeTemplate(
  params: WelcomeParams,
): { subject: string; html: string } {
  const nearbyMembers = params.nearbyMembers ?? 0;
  const mealsShared = params.mealsSharedMonthly ?? 0;
  const totalMembers = params.totalMembers ?? 0;

  const features: BulletItem[] = [
    {
      emoji: "🍎",
      title: "Share Surplus Food",
      description: "Post your extra groceries for neighbors",
      color: BRAND.primaryColor,
    },
    {
      emoji: "🗺️",
      title: "Discover Food Near You",
      description: "Browse the map to find available food",
      color: BRAND.accentTeal,
    },
    {
      emoji: "💬",
      title: "Connect & Chat",
      description: "Message members to coordinate pickups",
      color: BRAND.accentOrange,
    },
    {
      emoji: "🏆",
      title: "Join Challenges",
      description: "Participate in community challenges",
      color: BRAND.accentPurple,
    },
  ];

  // Determine what to show based on actual numbers
  const hasNearbyMembers = nearbyMembers >= NEARBY_THRESHOLD;
  const hasMealsStats = mealsShared >= MEALS_THRESHOLD;
  const isEarlyStage = !hasNearbyMembers && !hasMealsStats;

  // Build stats section based on what we have
  let statsSection = "";

  if (isEarlyStage) {
    // Show encouraging "early member" message instead of stats
    statsSection = growingCommunityBox();
  } else {
    // Build stats array with only meaningful numbers
    const stats: StatItem[] = [];

    if (hasNearbyMembers) {
      stats.push({
        value: nearbyMembers,
        label: "Members near you",
        color: BRAND.primaryColor,
      });
    } else if (totalMembers >= 50) {
      // Show total community if no nearby members but community exists
      stats.push({
        value: totalMembers,
        label: "Community members",
        color: BRAND.primaryColor,
      });
    }

    if (hasMealsStats) {
      stats.push({
        value: mealsShared,
        label: "Meals shared",
        color: BRAND.accentTeal,
      });
    }

    if (stats.length > 0) {
      statsSection = statsBar(stats);
    }
  }

  // Adjust welcome message based on community size
  const welcomeMessage = isEarlyStage
    ? `Welcome to <strong style="color: ${BRAND.primaryColor};">FoodShare</strong>! You're joining a growing movement of neighbors who are reducing food waste and building community through sharing.`
    : `Welcome to the <strong style="color: ${BRAND.primaryColor};">FoodShare</strong> community! You're joining neighbors who are reducing food waste and sharing delicious food together.`;

  // Adjust CTA message
  const ctaMessage = isEarlyStage
    ? `Be one of the first to share in your area! Every journey starts with a single step – why not post something you're not using?`
    : `Why not have a look around and see what's available near you?`;

  const content = `
    ${greeting(params.name)}
    ${paragraph(welcomeMessage)}
    ${statsSection}
    <p style="margin: 0 0 16px; font-size: 16px; line-height: 1.7; color: ${BRAND.textSecondary};"><strong>🌱 Here's what you can do:</strong></p>
    ${bulletList(features)}
    ${divider()}
    ${paragraph(ctaMessage, "0")}
  `;

  return {
    subject: "Welcome to FoodShare! 🎉",
    html: buildEmail({
      title: "Welcome to FoodShare! 🎉",
      subtitle: "Your journey to reducing food waste starts now",
      content,
      cta: {
        text: isEarlyStage ? "Share Something" : "Start Exploring",
        url: isEarlyStage
          ? `https://${
            Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
            "foodshare.club"
          }/new`
          : `https://${
            Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
            "foodshare.club"
          }/map`,
        emoji: isEarlyStage ? "🍎" : "🗺️",
      },
      footer: { showAppBadges: true, signOffMessage: "Happy sharing!" },
    }),
  };
}
