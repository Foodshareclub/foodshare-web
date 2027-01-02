import { welcomeTemplate } from "./welcome-template.ts";
import { emailVerificationTemplate } from "./email-verification-template.ts";
import { passwordResetTemplate } from "./password-reset-template.ts";
import { chatNotificationTemplate } from "./chat-notification-template.ts";
import { newListingTemplate } from "./new-listing-template.ts";
import { volunteerWelcomeTemplate } from "./volunteer-welcome-template.ts";
import { completeProfileTemplate } from "./complete-profile-template.ts";
import { firstShareTipsTemplate } from "./first-share-tips-template.ts";
import { milestoneTemplate } from "./milestone-template.ts";
import { reengagementTemplate } from "./reengagement-template.ts";
import { feedbackAlertTemplate } from "./feedback-alert-template.ts";
import { appReleaseTemplate } from "./app-release-template.ts";

// ============================================================================
// Export All Templates
// ============================================================================

export const templates = {
  welcome: welcomeTemplate,
  "email-verification": emailVerificationTemplate,
  "password-reset": passwordResetTemplate,
  "chat-notification": chatNotificationTemplate,
  "new-listing-nearby": newListingTemplate,
  "volunteer-welcome": volunteerWelcomeTemplate,
  "complete-profile": completeProfileTemplate,
  "first-share-tips": firstShareTipsTemplate,
  "milestone-celebration": milestoneTemplate,
  reengagement: reengagementTemplate,
  "feedback-alert": feedbackAlertTemplate,
  "app-release": appReleaseTemplate,
};

export type TemplateSlug = keyof typeof templates;

// ============================================================================
// Render Template by Slug
// ============================================================================

export function renderTemplate(
  slug: string,
  variables: Record<string, unknown>,
): { subject: string; html: string } | null {
  const templateFn = templates[slug as TemplateSlug];

  if (!templateFn) {
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return templateFn(variables as any);
}
