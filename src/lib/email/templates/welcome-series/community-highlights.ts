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
// TEMPLATE 5: Community Highlights
// ============================================================================
export const communityHighlightsTemplate: EmailTemplateDefinition = {
  name: "Community Highlights",
  slug: "community-highlights",
  subject: "See what your neighbors are sharing 🏘️",
  category: "automation",
  variables: ["first_name", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

Your local FoodShare community is thriving! Here's what's happening:

🏆 THIS WEEK'S HIGHLIGHTS
- Food items shared this week: 150+
- Pounds of food saved from waste: 400+
- New members joined: 50+

🌟 TOP SHARERS
Community members like you are making a difference every day by sharing surplus food with neighbors.

💡 DID YOU KNOW?
The average American household wastes about 30-40% of the food they buy. By sharing through FoodShare, you're directly fighting this waste.

Browse what's available near you: https://foodshare.club/map

Be part of the solution,
The FoodShare Team
`.trim(),
  html_content: emailWrapper(
    emailHeader("Community Highlights", "See what your neighbors are sharing") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0 0 25px; font-size: 16px; line-height: 1.8; color: #424245;">
                      Your local FoodShare community is thriving! Here's what's happening this week:
                    </p>
              `)}

              <!-- Impact Stats -->
              <p style="margin: 30px 0 15px; font-size: 13px; color: #86868b; text-align: center; text-transform: uppercase; letter-spacing: 2px; font-weight: 600;">This Week's Highlights</p>
              ${emailStats([
                { value: "150+", label: "Items<br/>Shared" },
                { value: "400+", label: "Lbs<br/>Saved" },
                { value: "50+", label: "New<br/>Members" },
              ])}

              ${emailAccentBox(
                `
                    <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #86868b;">
                      <strong style="color: ${BRAND_COLOR}; font-size: 15px;">💡 Did You Know?</strong><br>
                      The average American household wastes about 30-40% of the food they buy. By sharing through FoodShare, you're directly fighting this waste.
                    </p>
              `,
                "#ecfdf5",
              )}

              ${emailButton("Browse Food Near You", "https://foodshare.club/map")}
      `),
    {
      preheader: "Your community is thriving! See what neighbors are sharing this week.",
      title: "Community Highlights",
    },
  ),
};
