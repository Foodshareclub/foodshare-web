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
// TEMPLATE 2: Complete Profile
// ============================================================================
export const completeProfileTemplate: EmailTemplateDefinition = {
  name: "Complete Profile Reminder",
  slug: "complete-profile",
  subject: "Complete your FoodShare profile 📝",
  category: "automation",
  variables: ["first_name", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

A complete profile helps you connect better with your local food sharing community!

Why complete your profile?
- Build trust with neighbors
- Get personalized food alerts
- Stand out when sharing food
- Join local food-saving challenges

Complete your profile: https://foodshare.club/profile/edit

It only takes 2 minutes!

Best,
The FoodShare Team
`.trim(),
  html_content: emailWrapper(
    emailHeader("Complete Your Profile", "It only takes 2 minutes") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0 0 20px; font-size: 16px; line-height: 1.8; color: #424245;">
                      A complete profile helps you connect better with your local food sharing community. Here's why it matters:
                    </p>

                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${emailFeatureItem("🤝", "Build Trust", "Help neighbors know who you are before meeting")}
                      ${emailFeatureItem("🔔", "Get Personalized Alerts", "Receive notifications for food near you")}
                      ${emailFeatureItem("⭐", "Stand Out", "Complete profiles get more engagement")}
                      ${emailFeatureItem("🏆", "Join Challenges", "Earn badges and participate in local events")}
                    </table>

                    ${emailButton("Complete Your Profile", "https://foodshare.club/profile/edit")}
              `)}

              ${emailAccentBox(`
                    <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #86868b;">
                      <strong style="color: ${BRAND_COLOR}; font-size: 15px;">Quick tip:</strong><br>
                      Add a profile photo — it helps neighbors recognize you when you meet for pickups!
                    </p>
              `)}
      `),
    {
      preheader: "Complete your profile to get the most out of FoodShare!",
      title: "Complete Your Profile",
    },
  ),
};
