/**
 * Shared email HTML layout primitives (wrapper, header, cards, buttons, stats).
 * Moved verbatim from welcome-series.ts (t_d0ae83ae); only `export ` added.
 */

// Shared email constants
export const LOGO_URL = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/assets/logo-512.png`;
export const BRAND_COLOR = "#ff2d55";

/**
 * Enterprise email wrapper with full HTML structure
 * Matches the beautiful welcome-confirmation.html design
 */
export const emailWrapper = (
  content: string,
  options: {
    preheader?: string;
    title?: string;
  } = {},
) => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>${options.title || "FoodShare"}</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f7; color: #1d1d1f; -webkit-font-smoothing: antialiased;">

  <!-- Preheader Text (hidden) -->
  ${options.preheader ? `<div style="display: none; max-height: 0; overflow: hidden; mso-hide: all;">${options.preheader}</div>` : ""}

  <!-- Email Container -->
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #f5f5f7; padding: 60px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; background-color: #ffffff; border-radius: 20px; overflow: hidden;">

          <!-- Decorative Top Bar -->
          <tr>
            <td style="height: 6px; background-color: ${BRAND_COLOR};"></td>
          </tr>

          ${content}

          <!-- Footer Section -->
          <tr>
            <td style="background-color: #1d1d1f; padding: 50px 40px; text-align: center;">
              <!-- Social Media -->
              <p style="margin: 0 0 18px; font-size: 13px; color: #86868b; font-weight: 600; text-transform: uppercase; letter-spacing: 2px;">Connect With Us</p>

              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 30px;">
                <tr>
                  <td align="center">
                    <a href="https://facebook.com/foodshare" style="display: inline-block; margin: 0 8px; width: 44px; height: 44px; background-color: #2d2d2d; border-radius: 50%; line-height: 44px; text-align: center; text-decoration: none;"><span style="font-size: 20px; color: #ffffff; font-family: Georgia, serif; font-weight: bold;">f</span></a>
                    <a href="https://twitter.com/foodshare" style="display: inline-block; margin: 0 8px; width: 44px; height: 44px; background-color: #2d2d2d; border-radius: 50%; line-height: 44px; text-align: center; text-decoration: none;"><span style="font-size: 18px; color: #ffffff; font-weight: bold;">X</span></a>
                    <a href="https://instagram.com/foodshare" style="display: inline-block; margin: 0 8px; width: 44px; height: 44px; background-color: #2d2d2d; border-radius: 50%; line-height: 44px; text-align: center; text-decoration: none;"><span style="font-size: 18px; color: #ffffff; font-family: Arial, sans-serif; font-weight: 900;">IG</span></a>
                    <a href="https://linkedin.com/company/foodshare" style="display: inline-block; margin: 0 8px; width: 44px; height: 44px; background-color: #2d2d2d; border-radius: 50%; line-height: 44px; text-align: center; text-decoration: none;"><span style="font-size: 18px; color: #ffffff; font-family: Arial, sans-serif; font-weight: 700;">in</span></a>
                  </td>
                </tr>
              </table>

              <!-- Divider -->
              <table width="120" cellpadding="0" cellspacing="0" border="0" align="center" style="margin: 0 0 30px;">
                <tr>
                  <td style="height: 1px; background-color: #3d3d3d;"></td>
                </tr>
              </table>

              <!-- Footer Logo -->
              <table cellpadding="0" cellspacing="0" border="0" align="center">
                <tr>
                  <td style="background-color: #ffffff; border-radius: 50%; padding: 4px;">
                    <img src="${LOGO_URL}" alt="FoodShare" width="36" height="36" style="width: 36px; height: 36px; border-radius: 50%; display: block;">
                  </td>
                </tr>
              </table>

              <!-- Company Info -->
              <p style="margin: 20px 0 0; font-size: 15px; line-height: 1.5; color: #ffffff; font-weight: 600;">FoodShare LLC</p>
              <p style="margin: 8px 0 0; font-size: 12px; line-height: 1.5; color: #86868b;">4632 Winding Way, Sacramento, CA 95841</p>
              <p style="margin: 6px 0 0; font-size: 12px; line-height: 1.5; color: #86868b;">&copy; 2025 All Rights Reserved</p>

              <!-- Contact -->
              <p style="margin: 24px 0 0; font-size: 13px; color: #86868b;">
                Questions? <a href="mailto:support@foodshare.club" style="color: ${BRAND_COLOR}; text-decoration: none; font-weight: 600;">support@foodshare.club</a>
              </p>

              <!-- Footer Links -->
              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 28px 0 0;">
                <tr>
                  <td align="center">
                    <a href="https://foodshare.club/" style="display: inline-block; margin: 4px 6px; padding: 10px 20px; background-color: #2d2d2d; border-radius: 20px; color: #ffffff; text-decoration: none; font-size: 12px; font-weight: 600;">Visit Us</a>
                    <a href="https://foodshare.club/privacy" style="display: inline-block; margin: 4px 6px; padding: 10px 20px; background-color: #2d2d2d; border-radius: 20px; color: #ffffff; text-decoration: none; font-size: 12px; font-weight: 600;">Privacy</a>
                    <a href="{{unsubscribe_url}}" style="display: inline-block; margin: 4px 6px; padding: 10px 20px; background-color: #2d2d2d; border-radius: 20px; color: #ffffff; text-decoration: none; font-size: 12px; font-weight: 600;">Unsubscribe</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;

/**
 * Standard header with logo and title
 */
export const emailHeader = (title: string, subtitle?: string) => `
          <!-- Header with Logo -->
          <tr>
            <td style="background-color: ${BRAND_COLOR}; padding: 60px 40px 50px; text-align: center;">
              <!-- Logo Container -->
              <table width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" style="background-color: #ffffff; border-radius: 50%; padding: 8px;">
                      <tr>
                        <td>
                          <img src="${LOGO_URL}" alt="FoodShare Logo" width="90" height="90" style="width: 90px; height: 90px; border-radius: 50%; display: block;">
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <h1 style="margin: 28px 0 0; color: #ffffff; font-size: 36px; font-weight: 800; letter-spacing: -0.5px; line-height: 1.2;">${title}</h1>
              ${subtitle ? `<p style="margin: 16px 0 0; color: rgba(255, 255, 255, 0.95); font-size: 18px; font-weight: 500;">${subtitle}</p>` : ""}
            </td>
          </tr>
`;

/**
 * Content section wrapper
 */
export const emailContent = (content: string) => `
          <!-- Content Section -->
          <tr>
            <td style="padding: 50px 45px; background-color: #ffffff;">
              ${content}
            </td>
          </tr>
`;

/**
 * Card component for content sections
 */
export const emailCard = (content: string) => `
              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #fafafa; border-radius: 16px; border: 1px solid #e8e8ed;">
                <tr>
                  <td style="padding: 35px;">
                    ${content}
                  </td>
                </tr>
              </table>
`;

/**
 * Accent box with left border (for callouts)
 */
export const emailAccentBox = (content: string, bgColor = "#fff0f3") => `
              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: ${bgColor}; border-radius: 12px; margin-top: 25px;">
                <tr>
                  <td style="padding: 22px 25px; border-left: 4px solid ${BRAND_COLOR};">
                    ${content}
                  </td>
                </tr>
              </table>
`;

/**
 * CTA Button (with Outlook fallback)
 */
export const emailButton = (text: string, url: string) => `
              <table width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" style="padding: 25px 0;">
                    <!--[if mso]>
                    <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${url}" style="height:56px;v-text-anchor:middle;width:280px;" arcsize="50%" strokecolor="${BRAND_COLOR}" fillcolor="${BRAND_COLOR}">
                      <w:anchorlock/>
                      <center style="color:#ffffff;font-family:sans-serif;font-size:15px;font-weight:bold;">${text.toUpperCase()}</center>
                    </v:roundrect>
                    <![endif]-->
                    <!--[if !mso]><!-->
                    <a href="${url}" style="display: inline-block; padding: 18px 52px; background-color: ${BRAND_COLOR}; color: #ffffff; text-decoration: none; border-radius: 50px; font-weight: 700; font-size: 15px; text-transform: uppercase; letter-spacing: 1.5px;">${text}</a>
                    <!--<![endif]-->
                  </td>
                </tr>
              </table>
`;

/**
 * Stats row (for impact numbers)
 */
export const emailStats = (stats: { value: string; label: string; color?: string }[]) => `
              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #1d1d1f; border-radius: 16px; margin: 25px 0;">
                <tr>
                  ${stats
                    .map(
                      (stat, i) => `
                  <td width="${Math.floor(100 / stats.length)}%" style="text-align: center; padding: 28px 12px;${i > 0 ? " border-left: 1px solid #3d3d3d;" : ""}">
                    <p style="margin: 0; font-size: 36px; font-weight: 800; color: ${stat.color || BRAND_COLOR};">${stat.value}</p>
                    <p style="margin: 8px 0 0; font-size: 12px; color: #86868b; text-transform: uppercase; letter-spacing: 0.5px; line-height: 1.4;">${stat.label}</p>
                  </td>`,
                    )
                    .join("")}
                </tr>
              </table>
`;

/**
 * Feature list item
 */
export const emailFeatureItem = (emoji: string, title: string, description: string) => `
                    <tr>
                      <td style="padding: 12px 0;">
                        <table width="100%" cellpadding="0" cellspacing="0" border="0">
                          <tr>
                            <td width="50" style="vertical-align: top; font-size: 24px;">${emoji}</td>
                            <td>
                              <p style="margin: 0; font-size: 16px; font-weight: 700; color: #1d1d1f;">${title}</p>
                              <p style="margin: 4px 0 0; font-size: 14px; color: #424245; line-height: 1.5;">${description}</p>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
`;
