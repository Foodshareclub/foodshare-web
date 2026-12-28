import type { EmailVisualSettings } from "./types";

// Transform HTML with visual settings
export function transformHtmlWithSettings(html: string, settings: EmailVisualSettings): string {
  // Apply link color to all anchor tags
  let transformed = html.replace(/<a /g, `<a style="color: ${settings.linkColor}; text-decoration: underline;" `);

  // Apply button color to buttons/CTAs
  transformed = transformed.replace(
    /style="([^"]*)(background-color:\s*)(#[a-fA-F0-9]{6}|#[a-fA-F0-9]{3})/gi,
    `style="$1$2${settings.buttonColor}`,
  );

  return transformed;
}

// Generate full email HTML for export
export function generateFullEmailHtml(
  _to: string,
  subject: string,
  html: string,
  settings: EmailVisualSettings,
): string {
  const transformedContent = transformHtmlWithSettings(html, settings);
  const bgColor = settings.darkMode ? "#18181b" : settings.backgroundColor;
  const textColor = settings.darkMode ? "#e4e4e7" : settings.textColor;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: ${bgColor}; font-family: ${settings.fontFamily};">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: ${bgColor};">
    <tr>
      <td align="center" style="padding: 40px 20px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width: 600px; background-color: ${settings.darkMode ? "#27272a" : "#ffffff"}; border-radius: ${settings.borderRadius}px;">
          ${
            settings.showHeader
              ? `
          <tr>
            <td style="background-color: ${settings.headerColor}; padding: 40px 30px; text-align: center; border-radius: ${settings.borderRadius}px ${settings.borderRadius}px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 24px; font-weight: 700;">${subject}</h1>
            </td>
          </tr>
          `
              : ""
          }
          <tr>
            <td style="padding: ${settings.padding}px; font-size: ${settings.fontSize}px; line-height: ${settings.lineHeight}; letter-spacing: ${settings.letterSpacing}px; color: ${textColor}; text-align: ${settings.textAlign};">
              ${transformedContent}
            </td>
          </tr>
          ${
            settings.showFooter
              ? `
          <tr>
            <td style="background-color: ${settings.headerColor}; padding: 24px; text-align: center; border-radius: 0 0 ${settings.borderRadius}px ${settings.borderRadius}px;">
              <p style="margin: 0; color: rgba(255,255,255,0.9); font-size: 13px;">FoodShare © ${new Date().getFullYear()}</p>
              <p style="margin: 8px 0 0; color: rgba(255,255,255,0.8); font-size: 12px;">
                <a href="#" style="color: #fff; text-decoration: underline;">Privacy</a> • 
                <a href="#" style="color: #fff; text-decoration: underline;">Terms</a> • 
                <a href="#" style="color: #fff; text-decoration: underline;">Unsubscribe</a>
              </p>
            </td>
          </tr>
          `
              : ""
          }
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
