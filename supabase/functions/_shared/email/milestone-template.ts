import { BRAND, buildEmail, infoBox, paragraph } from "./template-components.ts";

// ============================================================================
// Template: Milestone Celebration
// ============================================================================

export interface MilestoneParams {
  name: string;
  milestoneName: string;
  milestoneDescription: string;
  milestoneEmoji?: string;
  percentile?: number;
  nextMilestone?: string;
}

export function milestoneTemplate(
  params: MilestoneParams,
): { subject: string; html: string } {
  const emoji = params.milestoneEmoji || "🏆";
  const percentile = params.percentile || 10;
  const nextMilestone = params.nextMilestone ||
    "Keep sharing to unlock your next achievement!";

  const milestoneBox = `
    <div style="margin: 24px 0; padding: 32px; background: linear-gradient(135deg, ${BRAND.accentPurple} 0%, #A78BFA 100%); border-radius: 16px; text-align: center;">
      <p style="margin: 0; font-size: 64px;">${emoji}</p>
      <p style="margin: 16px 0 0; font-size: 24px; font-weight: 800; color: #ffffff;">${params.milestoneName}</p>
      <p style="margin: 8px 0 0; font-size: 16px; color: rgba(255,255,255,0.9);">${params.milestoneDescription}</p>
    </div>
  `;

  const content = `
    <p style="margin: 0 0 20px; font-size: 17px; line-height: 1.7; color: ${BRAND.textPrimary};">Congratulations <strong>${params.name}</strong>! 🎊</p>
    ${milestoneBox}
    ${
    paragraph(
      `This achievement puts you in the top <strong style="color: ${BRAND.primaryColor};">${percentile}%</strong> of FoodShare members. Keep up the amazing work!`,
    )
  }
    ${infoBox("Next Goal", nextMilestone, "🎯")}
  `;

  return {
    subject: `🎉 Achievement Unlocked: ${params.milestoneName}!`,
    html: buildEmail({
      title: "🎉 Achievement Unlocked!",
      subtitle: "You've reached an amazing milestone",
      content,
      cta: {
        text: "View All Achievements",
        url: `https://${
          Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
          "foodshare.club"
        }/achievements`,
        emoji: "🏆",
      },
    }),
  };
}
