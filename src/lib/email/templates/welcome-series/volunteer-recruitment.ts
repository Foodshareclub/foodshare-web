import type { EmailTemplateDefinition } from "./types";
import {
  BRAND_COLOR,
  emailAccentBox,
  emailButton,
  emailCard,
  emailContent,
  emailFeatureItem,
  emailHeader,
  emailStats,
  emailWrapper,
} from "./layout";

// ============================================================================
// TEMPLATE 6: Volunteer Recruitment
// ============================================================================
export const volunteerRecruitmentTemplate: EmailTemplateDefinition = {
  name: "Volunteer Recruitment",
  slug: "volunteer-recruitment",
  subject: "Volunteer with FoodShare - Make a Difference in Your Community 🤝",
  category: "marketing",
  variables: ["first_name", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

You've been part of the FoodShare community, and we've loved having you! Now, we're inviting you to take the next step and become a volunteer.

THE PROBLEM WE'RE SOLVING TOGETHER:
- 40% of food produced goes to waste
- 210,000 Sacramento residents face food insecurity
- Every volunteer hour saves ~10 lbs of food

"I used to throw away so much food. Now I share it with my neighbors. This is what community should be." — Sarah M., FoodShare Volunteer

WHY VOLUNTEER?

Make a Real Difference - Help neighbors access fresh food while reducing waste.

Join an Amazing Team - Connect with like-minded people who care about community.

Grow Your Skills - Gain experience in organizing, food safety, and events.

Flexible Commitment - 2 hours/month to 10 hours/week — we have roles that fit your life.

VOLUNTEER ROLES AVAILABLE:

- Food Rescue Coordinators - Collect and distribute surplus food
- Community Ambassadors - Spread the word and onboard new members
- Event Helpers - Support food sharing events and pop-ups
- Tech Champions - Help neighbors navigate the app

Apply now: https://foodshare.club/volunteer

Questions? Reply to this email or reach out at support@foodshare.club

Together, we're building a community where no good food goes to waste.

With gratitude,
The FoodShare Team
`.trim(),
  html_content: emailWrapper(
    emailHeader("Volunteer With Us", "Make a difference in your community") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0 0 20px; font-size: 16px; line-height: 1.8; color: #424245;">
                      You've been part of the FoodShare community, and we've loved having you! Now, we're inviting you to take the next step and become a <strong style="color: #1d1d1f;">volunteer</strong>.
                    </p>
                    <p style="margin: 0; font-size: 16px; line-height: 1.8; color: #424245;">
                      Our volunteers are the heartbeat of FoodShare — they're the ones making sure good food reaches neighbors in need.
                    </p>
              `)}

              <!-- Impact Stats -->
              <p style="margin: 30px 0 15px; font-size: 13px; color: #86868b; text-align: center; text-transform: uppercase; letter-spacing: 2px; font-weight: 600;">The Problem We're Solving Together</p>
              ${emailStats([
                { value: "40%", label: "of food produced<br/>goes to waste" },
                { value: "210K", label: "Sacramento residents<br/>face food insecurity" },
                { value: "10 lbs", label: "of food saved<br/>per volunteer hour" },
              ])}

              <!-- Testimonial -->
              ${emailCard(`
                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="text-align: center; padding: 10px 20px;">
                          <p style="margin: 0 0 20px; font-size: 20px; font-style: italic; color: #424245; line-height: 1.6;">
                            "I used to throw away so much food. Now I share it with my neighbors. This is what community should be."
                          </p>
                          <p style="margin: 0; font-size: 14px; color: #86868b;">
                            <strong style="color: ${BRAND_COLOR};">— Sarah M.</strong>, FoodShare Volunteer
                          </p>
                        </td>
                      </tr>
                    </table>
              `)}

              <!-- Why Volunteer -->
              <p style="margin: 35px 0 20px; font-size: 15px; font-weight: 700; color: ${BRAND_COLOR}; text-transform: uppercase; letter-spacing: 1px;">Why Volunteer?</p>
              ${emailCard(`
                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${emailFeatureItem("🏘️", "Make a Real Difference", "Help neighbors access fresh food while reducing waste")}
                      ${emailFeatureItem("👥", "Join an Amazing Team", "Connect with like-minded people who care about community")}
                      ${emailFeatureItem("🌱", "Grow Your Skills", "Gain experience in organizing, food safety, and events")}
                      ${emailFeatureItem("💪", "Flexible Commitment", "2 hours/month to 10 hours/week — we have roles that fit your life")}
                    </table>
              `)}

              <!-- Volunteer Roles -->
              ${emailAccentBox(`
                    <p style="margin: 0 0 15px; font-size: 15px; font-weight: 700; color: ${BRAND_COLOR};">Volunteer Roles Available</p>
                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="padding: 10px 0; border-bottom: 1px solid #ffe4e9;">
                          <strong style="color: #1d1d1f;">Food Rescue Coordinators</strong>
                          <p style="margin: 4px 0 0; font-size: 13px; color: #86868b;">Collect and distribute surplus food from local businesses</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 0; border-bottom: 1px solid #ffe4e9;">
                          <strong style="color: #1d1d1f;">Community Ambassadors</strong>
                          <p style="margin: 4px 0 0; font-size: 13px; color: #86868b;">Spread the word and help onboard new members</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 0; border-bottom: 1px solid #ffe4e9;">
                          <strong style="color: #1d1d1f;">Event Helpers</strong>
                          <p style="margin: 4px 0 0; font-size: 13px; color: #86868b;">Support food sharing events and community pop-ups</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 0;">
                          <strong style="color: #1d1d1f;">Tech Champions</strong>
                          <p style="margin: 4px 0 0; font-size: 13px; color: #86868b;">Help neighbors navigate the app and platform</p>
                        </td>
                      </tr>
                    </table>
              `)}

              ${emailButton("Apply to Volunteer", "https://foodshare.club/volunteer")}
      `),
    {
      preheader: "Join our volunteer team and help reduce food waste in Sacramento!",
      title: "Volunteer with FoodShare",
    },
  ),
};
