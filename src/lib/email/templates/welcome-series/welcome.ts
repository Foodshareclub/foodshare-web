import type { EmailTemplateDefinition } from "./types";
import {
  BRAND_COLOR,
  emailAccentBox,
  emailButton,
  emailCard,
  emailContent,
  emailFeatureItem,
  emailHeader,
  emailWrapper,
} from "./layout";

// ============================================================================
// TEMPLATE 1: Welcome Email
// ============================================================================
export const welcomeTemplate: EmailTemplateDefinition = {
  name: "Welcome Email",
  slug: "welcome",
  subject: "Welcome to FoodShare! 🍎",
  category: "automation",
  variables: ["first_name", "unsubscribe_url"],
  plain_text_content: `
Welcome to FoodShare, {{first_name}}!

You're now part of a growing community dedicated to reducing food waste and sharing delicious meals with neighbors.

What You Can Do:
- Share surplus food with your community
- Discover food near you on our interactive map
- Connect & chat with neighbors to coordinate pickups
- Track your positive impact on the environment

Get started: https://foodshare.club

Questions? Reply to this email or reach us at support@foodshare.club

FoodShare - Reducing food waste, one share at a time
`.trim(),
  html_content: emailWrapper(
    emailHeader("Welcome to FoodShare!", "Join the movement to reduce food waste") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0 0 20px; font-size: 16px; line-height: 1.8; color: #424245;">
                      You're now part of a growing community dedicated to <strong style="color: #1d1d1f;">reducing food waste</strong> and <strong style="color: #1d1d1f;">sharing delicious meals</strong> with neighbors.
                    </p>

                    <p style="margin: 0 0 25px; font-size: 16px; line-height: 1.8; color: #424245;">
                      Every year, millions of pounds of perfectly good food goes to waste — together, we can change that!
                    </p>

                    <p style="margin: 0 0 20px; font-size: 15px; font-weight: 700; color: ${BRAND_COLOR}; text-transform: uppercase; letter-spacing: 1px;">What You Can Do</p>

                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${emailFeatureItem("🍎", "Share Surplus Food", "Post extras for neighbors to pick up")}
                      ${emailFeatureItem("🗺️", "Discover Food Near You", "Browse the interactive map")}
                      ${emailFeatureItem("💬", "Connect & Chat", "Coordinate pickups with neighbors")}
                      ${emailFeatureItem("📊", "Track Your Impact", "See how much food you've saved")}
                    </table>

                    ${emailButton("Explore the Map", "https://foodshare.club/map")}
              `)}

              ${emailAccentBox(`
                    <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #86868b;">
                      <strong style="color: ${BRAND_COLOR}; font-size: 15px;">Ready to make a difference?</strong><br>
                      Start by browsing what's available near you, or share your first item today!
                    </p>
              `)}
      `),
    {
      preheader: "Welcome to FoodShare! Start sharing food with your community today.",
      title: "Welcome to FoodShare",
    },
  ),
};
