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
// TEMPLATE 4: First Share Tips
// ============================================================================
export const firstShareTipsTemplate: EmailTemplateDefinition = {
  name: "First Share Tips",
  slug: "first-share-tips",
  subject: "Ready to share your first food? 🥗",
  category: "automation",
  variables: ["first_name", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

Ready to share your first food item? Here's how to create a listing that gets claimed quickly:

📸 Take Great Photos
- Use natural lighting
- Show the actual quantity
- Multiple angles help

✍️ Write a Clear Description
- What it is and how much
- When it was made/purchased
- Any allergens or dietary info

📍 Set Pickup Details
- Specific location (porch, lobby, etc.)
- Available times
- Any special instructions

⏰ Set a Realistic Expiry
- Consider food type
- Don't wait until last minute
- Better to share while fresh

Share your first item: https://foodshare.club/create

Pro tip: Start with non-perishables to get comfortable with the process!

Happy sharing,
The FoodShare Team
`.trim(),
  html_content: emailWrapper(
    emailHeader("Ready to Share?", "Tips for your first food listing") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0 0 25px; font-size: 16px; line-height: 1.8; color: #424245;">
                      Ready to share your first food item? Here's how to create a listing that gets claimed quickly:
                    </p>

                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${emailFeatureItem("📸", "Take Great Photos", "Use natural lighting, show quantity, multiple angles help")}
                      ${emailFeatureItem("✍️", "Write a Clear Description", "What it is, how much, when made, any allergens")}
                      ${emailFeatureItem("📍", "Set Pickup Details", "Specific location, available times, special instructions")}
                      ${emailFeatureItem("⏰", "Set Smart Timing", "Share while fresh, set realistic expiry dates")}
                    </table>

                    ${emailButton("Share Your First Item", "https://foodshare.club/create")}
              `)}

              ${emailAccentBox(`
                    <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #86868b;">
                      <strong style="color: ${BRAND_COLOR}; font-size: 15px;">💡 Pro tip:</strong><br>
                      Start with non-perishables to get comfortable with the process!
                    </p>
              `)}
      `),
    {
      preheader: "Tips for creating your first food listing on FoodShare!",
      title: "First Share Tips",
    },
  ),
};
