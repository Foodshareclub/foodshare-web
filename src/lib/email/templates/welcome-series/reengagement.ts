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
// TEMPLATE 10: Re-engagement (We Miss You)
// ============================================================================
export const reengagementTemplate: EmailTemplateDefinition = {
  name: "We Miss You",
  slug: "reengagement-miss-you",
  subject: "We miss you, {{first_name}}! Your neighbors are still sharing 🥗",
  category: "automation",
  variables: ["first_name", "days_inactive", "nearby_listings", "community_meals_saved", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

We noticed you haven't been on FoodShare in a while, and we wanted to check in. Your neighbors miss you!

WHILE YOU WERE AWAY:
- Your community saved {{community_meals_saved}} meals
- {{nearby_listings}} new listings posted near you
- New neighbors joined and are ready to share

WHAT'S NEW:
We've been busy making FoodShare even better — faster map loading, easier posting, and more ways to connect with neighbors.

Come back and see what's cooking: https://foodshare.club/map

Whether you're sharing or claiming, your participation makes our community stronger. We'd love to see you back!

Warmly,
The FoodShare Team

P.S. Got feedback? We'd love to hear why you've been away. Just reply to this email.
`.trim(),
  html_content: emailWrapper(
    emailHeader("We Miss You!", "Your neighbors are still sharing") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0; font-size: 16px; line-height: 1.8; color: #424245;">
                      We noticed you haven't been on FoodShare in a while, and we wanted to check in. <strong style="color: #1d1d1f;">Your neighbors miss you!</strong>
                    </p>
              `)}

              <!-- What's Happened Stats -->
              <p style="margin: 30px 0 15px; font-size: 13px; color: #86868b; text-align: center; text-transform: uppercase; letter-spacing: 2px; font-weight: 600;">While You Were Away</p>
              ${emailStats([
                { value: "{{community_meals_saved}}", label: "Meals Saved<br/>by your community" },
                {
                  value: "{{nearby_listings}}",
                  label: "New Listings<br/>posted near you",
                  color: "#10b981",
                },
              ])}

              ${emailAccentBox(`
                    <p style="margin: 0 0 12px; font-size: 15px; font-weight: 700; color: ${BRAND_COLOR};">✨ What's New</p>
                    <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #86868b;">
                      We've been busy making FoodShare even better — faster map loading, easier posting, and more ways to connect with neighbors.
                    </p>
              `)}

              <p style="margin: 25px 0; font-size: 16px; line-height: 1.7; color: #424245; text-align: center;">
                Whether you're sharing or claiming, your participation makes our community stronger. <strong style="color: #1d1d1f;">We'd love to see you back!</strong>
              </p>

              ${emailButton("See What's Cooking", "https://foodshare.club/map")}

              <p style="margin: 24px 0 0; font-size: 14px; color: #86868b; text-align: center;">
                P.S. Got feedback? We'd love to hear why you've been away.<br/>Just reply to this email — we read every message.
              </p>
      `),
    {
      preheader: "We miss you! Your neighbors are still sharing food on FoodShare.",
      title: "We Miss You",
    },
  ),
};
