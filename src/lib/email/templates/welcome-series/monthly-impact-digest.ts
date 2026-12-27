import type { EmailTemplateDefinition } from "./types";
import {
  BRAND_COLOR,
  emailAccentBox,
  emailButton,
  emailCard,
  emailContent,
  emailHeader,
  emailStats,
  emailWrapper,
} from "./layout";

// ============================================================================
// TEMPLATE 7: Monthly Impact Digest
// ============================================================================
export const monthlyImpactDigestTemplate: EmailTemplateDefinition = {
  name: "Monthly Impact Digest",
  slug: "monthly-impact-digest",
  subject: "Your Community Impact This Month 🌟",
  category: "automation",
  variables: [
    "first_name",
    "month_name",
    "meals_saved",
    "co2_prevented",
    "new_neighbors",
    "top_sharer",
    "unsubscribe_url",
  ],
  plain_text_content: `
Hi {{first_name}},

What a month for our FoodShare community! Here's what we accomplished together in {{month_name}}:

YOUR COMMUNITY'S IMPACT:
- {{meals_saved}} meals saved from waste
- {{co2_prevented}} lbs of CO2 prevented
- {{new_neighbors}} new neighbors joined

COMMUNITY SPOTLIGHT:
This month's top sharer is {{top_sharer}}! Thank you for making a difference.

YOUR PERSONAL STATS:
Check your impact dashboard to see how you've contributed to these amazing numbers.

View your impact: https://foodshare.club/profile/impact

Every share counts. Every meal matters. Thank you for being part of this community.

See you next month,
The FoodShare Team
`.trim(),
  html_content: emailWrapper(
    emailHeader("{{month_name}} Impact Report", "Look what we accomplished together!") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0; font-size: 16px; line-height: 1.8; color: #424245;">
                      What a month for our FoodShare community! Here's what we accomplished <strong style="color: #1d1d1f;">together</strong> in {{month_name}}:
                    </p>
              `)}

              <!-- Impact Stats -->
              <p style="margin: 30px 0 15px; font-size: 13px; color: #86868b; text-align: center; text-transform: uppercase; letter-spacing: 2px; font-weight: 600;">Community Impact</p>
              ${emailStats([
                { value: "{{meals_saved}}", label: "Meals<br/>Saved" },
                { value: "{{co2_prevented}}", label: "Lbs CO2<br/>Prevented", color: "#10b981" },
                { value: "{{new_neighbors}}", label: "New<br/>Neighbors", color: "#3b82f6" },
              ])}

              <!-- Community Spotlight -->
              ${emailCard(`
                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="text-align: center; padding: 10px 20px;">
                          <p style="margin: 0 0 8px; font-size: 12px; color: ${BRAND_COLOR}; text-transform: uppercase; letter-spacing: 1px; font-weight: 600;">Community Spotlight</p>
                          <p style="margin: 0 0 8px; font-size: 24px; font-weight: 700; color: #1d1d1f;">🏆 {{top_sharer}}</p>
                          <p style="margin: 0; font-size: 14px; color: #86868b;">This month's top sharer — thank you for making a difference!</p>
                        </td>
                      </tr>
                    </table>
              `)}

              ${emailAccentBox(`
                    <p style="margin: 0 0 12px; font-size: 15px; font-weight: 700; color: ${BRAND_COLOR};">📊 Your Personal Impact</p>
                    <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #86868b;">
                      Check your impact dashboard to see how you've contributed to these amazing community numbers.
                    </p>
              `)}

              ${emailButton("View My Impact", "https://foodshare.club/profile/impact")}

              <p style="margin: 24px 0 0; font-size: 16px; color: #424245; text-align: center; font-style: italic;">
                Every share counts. Every meal matters.<br/>Thank you for being part of this community. 💚
              </p>
      `),
    {
      preheader: "See what our community accomplished together this month!",
      title: "Monthly Impact Digest",
    },
  ),
};
