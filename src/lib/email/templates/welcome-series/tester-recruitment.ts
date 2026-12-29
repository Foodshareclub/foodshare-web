import type { EmailTemplateDefinition } from "./types";
import { BRAND_COLOR, emailAccentBox, emailCard, emailContent, emailHeader, emailWrapper } from "./layout";

// ============================================================================
// TEMPLATE 3: Tester Recruitment (Web + iOS)
// ============================================================================
export const testerRecruitmentTemplate: EmailTemplateDefinition = {
  name: "Beta Tester Recruitment",
  slug: "tester-recruitment",
  subject: "Help Shape FoodShare's Future - Join Our Beta Program 🚀",
  category: "automation",
  variables: ["first_name", "unsubscribe_url"],
  plain_text_content: `
Hi {{first_name}},

We're building FoodShare across multiple platforms and need passionate testers like you!

🌐 WEB APP BETA
Test new features on foodshare.club before public release
- Works on any browser
- No installation required
- Help us improve the experience

Sign up: https://forms.gle/web-tester-form

📱 iOS APP BETA (TestFlight)
Get early access to our native iPhone app
- Requires iPhone/iPad with iOS 17+
- Native push notifications & offline support
- First to try new mobile features

Sign up: https://forms.gle/ios-tester-form

As a beta tester, you'll get:
- Early access to new features
- Direct communication with our team
- Credit as a founding contributor
- Input on product direction

We review applications weekly and send TestFlight invites within 48 hours.

Thank you for being part of the FoodShare community!

Best,
The FoodShare Team
`.trim(),
  html_content: emailWrapper(
    emailHeader("Join Our Beta Program", "Help shape the future of FoodShare") +
      emailContent(`
              <p style="margin: 0 0 20px; font-size: 18px; line-height: 1.7; color: #1d1d1f;">
                Hi <strong style="color: ${BRAND_COLOR};">{{first_name}}</strong>,
              </p>

              ${emailCard(`
                    <p style="margin: 0 0 25px; font-size: 16px; line-height: 1.8; color: #424245;">
                      We're building FoodShare across multiple platforms and need passionate testers like you to help us get it right. Choose your platform (or both!):
                    </p>

                    <!-- Web App Section -->
                    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #f0fdf4; border-radius: 12px; margin-bottom: 20px;">
                      <tr>
                        <td style="padding: 25px; border-left: 4px solid #16a34a;">
                          <p style="margin: 0 0 12px; font-size: 17px; font-weight: 700; color: #15803d;">🌐 Web App Beta</p>
                          <p style="margin: 0 0 16px; font-size: 14px; color: #166534; line-height: 1.6;">Test new features on foodshare.club before public release</p>
                          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom: 16px;">
                            <tr><td style="padding: 4px 0; font-size: 13px; color: #166534;">• Works on any browser (Chrome, Safari, Firefox)</td></tr>
                            <tr><td style="padding: 4px 0; font-size: 13px; color: #166534;">• No installation required</td></tr>
                            <tr><td style="padding: 4px 0; font-size: 13px; color: #166534;">• Test responsive design on desktop & mobile</td></tr>
                          </table>
                          <a href="https://forms.gle/web-tester-form" style="display: inline-block; background-color: #16a34a; color: #ffffff; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px;">Join Web Beta →</a>
                        </td>
                      </tr>
                    </table>

                    <!-- iOS App Section -->
                    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #eff6ff; border-radius: 12px;">
                      <tr>
                        <td style="padding: 25px; border-left: 4px solid #2563eb;">
                          <p style="margin: 0 0 12px; font-size: 17px; font-weight: 700; color: #1d4ed8;">📱 iOS App Beta (TestFlight)</p>
                          <p style="margin: 0 0 16px; font-size: 14px; color: #1e40af; line-height: 1.6;">Get early access to our native iPhone app</p>
                          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom: 16px;">
                            <tr><td style="padding: 4px 0; font-size: 13px; color: #1e40af;">• Requires iPhone/iPad with iOS 17+</td></tr>
                            <tr><td style="padding: 4px 0; font-size: 13px; color: #1e40af;">• Native push notifications & offline support</td></tr>
                            <tr><td style="padding: 4px 0; font-size: 13px; color: #1e40af;">• Camera integration for food photos</td></tr>
                          </table>
                          <a href="https://forms.gle/ios-tester-form" style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px;">Join iOS TestFlight →</a>
                        </td>
                      </tr>
                    </table>
              `)}

              ${emailAccentBox(`
                    <p style="margin: 0 0 12px; font-size: 15px; font-weight: 700; color: ${BRAND_COLOR};">What testers receive:</p>
                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr><td style="padding: 4px 0; font-size: 14px; color: #86868b;">✓ Early access to new features</td></tr>
                      <tr><td style="padding: 4px 0; font-size: 14px; color: #86868b;">✓ Direct communication with our team</td></tr>
                      <tr><td style="padding: 4px 0; font-size: 14px; color: #86868b;">✓ Credit as a founding contributor</td></tr>
                      <tr><td style="padding: 4px 0; font-size: 14px; color: #86868b;">✓ Input on product direction</td></tr>
                    </table>
              `)}

              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 28px 0 0;">
                <tr>
                  <td style="padding: 20px 25px; text-align: center; background-color: #fef3c7; border-radius: 12px;">
                    <p style="margin: 0; font-size: 13px; line-height: 1.6; color: #92400e;">
                      <strong style="color: #78350f;">Note:</strong> We review applications weekly. TestFlight invites are sent within 48 hours of approval.
                    </p>
                  </td>
                </tr>
              </table>
      `),
    {
      preheader: "Join our beta program and help shape FoodShare's future!",
      title: "Beta Tester Recruitment",
    },
  ),
};
