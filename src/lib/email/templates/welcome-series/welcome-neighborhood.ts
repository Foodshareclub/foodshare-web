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
// TEMPLATE 9: Welcome to the Neighborhood
// ============================================================================
export const welcomeNeighborhoodTemplate: EmailTemplateDefinition = {
  name: "Welcome to the Neighborhood",
  slug: "welcome-neighborhood",
  subject: "Welcome to the neighborhood, {{first_name}}! 🏘️",
  category: "automation",
  variables: ["first_name", "neighborhood_name", "nearby_sharers", "recent_listings", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

Welcome to the {{neighborhood_name}} FoodShare community! 🏘️

You've just joined a group of neighbors who believe that good food shouldn't go to waste. Here's what's happening in your area:

YOUR NEIGHBORS:
{{nearby_sharers}} neighbors are already sharing food near you.

RECENT LISTINGS NEARBY:
{{recent_listings}}

GETTING STARTED:

1. Complete your profile - Help neighbors know who you are
2. Browse the map - See what's available nearby
3. Share something - Got extras? Post your first listing!

Explore your neighborhood: https://foodshare.club/map

We're excited to have you. Welcome to the family!

The FoodShare Team
`.trim(),
  html_content: emailWrapper(
    emailHeader("Welcome to {{neighborhood_name}}!", "Your neighbors are excited to meet you") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0; font-size: 16px; line-height: 1.8; color: #424245;">
                      Welcome to the <strong style="color: #1d1d1f;">{{neighborhood_name}}</strong> FoodShare community! You've just joined a group of neighbors who believe that good food shouldn't go to waste.
                    </p>
              `)}

              <!-- Neighbors Stat -->
              ${emailStats([
                {
                  value: "{{nearby_sharers}}",
                  label: "Neighbors already<br/>sharing near you",
                  color: "#10b981",
                },
              ])}

              <!-- Getting Started Steps -->
              ${emailAccentBox(`
                    <p style="margin: 0 0 16px; font-size: 15px; font-weight: 700; color: ${BRAND_COLOR};">🚀 Getting Started</p>
                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="padding: 10px 0; border-bottom: 1px solid #ffe4e9;">
                          <strong style="color: #1d1d1f;">1. Complete your profile</strong>
                          <p style="margin: 4px 0 0; font-size: 13px; color: #86868b;">Help neighbors know who you are</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 0; border-bottom: 1px solid #ffe4e9;">
                          <strong style="color: #1d1d1f;">2. Browse the map</strong>
                          <p style="margin: 4px 0 0; font-size: 13px; color: #86868b;">See what's available nearby</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 0;">
                          <strong style="color: #1d1d1f;">3. Share something</strong>
                          <p style="margin: 4px 0 0; font-size: 13px; color: #86868b;">Got extras? Post your first listing!</p>
                        </td>
                      </tr>
                    </table>
              `)}

              ${emailButton("Explore Your Neighborhood", "https://foodshare.club/map")}

              <p style="margin: 24px 0 0; font-size: 16px; color: #424245; text-align: center; font-style: italic;">
                We're excited to have you. Welcome to the family! 💚
              </p>
      `),
    {
      preheader: "Welcome to your neighborhood on FoodShare! Your neighbors are ready to share.",
      title: "Welcome to the Neighborhood",
    },
  ),
};
