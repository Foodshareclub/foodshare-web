import type { EmailTemplateDefinition } from "./types";
import { BRAND_COLOR, emailButton, emailCard, emailContent, emailHeader, emailStats, emailWrapper } from "./layout";

// ============================================================================
// TEMPLATE 8: Milestone Celebration
// ============================================================================
export const milestoneCelebrationTemplate: EmailTemplateDefinition = {
  name: "Milestone Celebration",
  slug: "milestone-celebration",
  subject: "🎉 You've reached a milestone on FoodShare!",
  category: "automation",
  variables: ["first_name", "milestone_type", "milestone_number", "total_meals", "total_co2", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

🎉 CONGRATULATIONS! You've just hit a huge milestone!

You've shared {{milestone_number}} {{milestone_type}} on FoodShare!

YOUR TOTAL IMPACT:
- {{total_meals}} meals shared with neighbors
- {{total_co2}} lbs of CO2 prevented
- Countless smiles created

You're not just sharing food — you're building community and protecting our planet. That's something to be proud of!

Keep up the amazing work. Your neighbors appreciate you.

Share more: https://foodshare.club/create

With gratitude,
The FoodShare Team

P.S. Share this milestone on social media and inspire others to join the movement!
`.trim(),
  html_content: emailWrapper(
    emailHeader("Congratulations! 🎉", "You've reached a milestone") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              <!-- Milestone Badge -->
              ${emailCard(`
                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="text-align: center; padding: 20px;">
                          <p style="margin: 0 0 8px; font-size: 48px;">🏆</p>
                          <p style="margin: 0 0 8px; font-size: 12px; color: #92400e; text-transform: uppercase; letter-spacing: 1px; font-weight: 600;">Milestone Achieved</p>
                          <p style="margin: 0; font-size: 32px; font-weight: 800; color: #1d1d1f;">{{milestone_number}} {{milestone_type}}</p>
                        </td>
                      </tr>
                    </table>
              `)}

              <p style="margin: 25px 0; font-size: 16px; line-height: 1.7; color: #424245; text-align: center;">
                You're not just sharing food — you're <strong style="color: #1d1d1f;">building community</strong> and <strong style="color: #1d1d1f;">protecting our planet</strong>. That's something to be proud of!
              </p>

              <!-- Total Impact Stats -->
              <p style="margin: 30px 0 15px; font-size: 13px; color: #86868b; text-align: center; text-transform: uppercase; letter-spacing: 2px; font-weight: 600;">Your Total Impact</p>
              ${emailStats([
                { value: "{{total_meals}}", label: "Meals<br/>Shared" },
                { value: "{{total_co2}}", label: "Lbs CO2<br/>Prevented", color: "#10b981" },
              ])}

              ${emailButton("Keep Sharing", "https://foodshare.club/create")}

              <p style="margin: 24px 0 0; font-size: 14px; color: #86868b; text-align: center;">
                P.S. Share this milestone on social media and inspire others to join the movement! 🚀
              </p>
      `),
    {
      preheader: "Congratulations! You've reached a milestone on FoodShare!",
      title: "Milestone Celebration",
    },
  ),
};
