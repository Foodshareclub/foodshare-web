/**
 * Email Template Builder
 *
 * Generates all FoodShare email templates using the componentized system.
 * This is the SINGLE SOURCE OF TRUTH for all email templates.
 *
 * Usage:
 * - Edge Functions: Import and call template functions directly
 * - Database Seeding: Run `deno run template-builder.ts --generate-sql`
 * - Preview: Run `deno run template-builder.ts --preview welcome`
 */

export { type WelcomeParams, welcomeTemplate } from "./welcome-template.ts";
export {
  type EmailVerificationParams,
  emailVerificationTemplate,
} from "./email-verification-template.ts";
export { type PasswordResetParams, passwordResetTemplate } from "./password-reset-template.ts";
export {
  type ChatNotificationParams,
  chatNotificationTemplate,
} from "./chat-notification-template.ts";
export { type NewListingParams, newListingTemplate } from "./new-listing-template.ts";
export {
  type VolunteerWelcomeParams,
  volunteerWelcomeTemplate,
} from "./volunteer-welcome-template.ts";
export {
  type CompleteProfileParams,
  completeProfileTemplate,
} from "./complete-profile-template.ts";
export { type FirstShareTipsParams, firstShareTipsTemplate } from "./first-share-tips-template.ts";
export { type MilestoneParams, milestoneTemplate } from "./milestone-template.ts";
export { type ReengagementParams, reengagementTemplate } from "./reengagement-template.ts";
export { type FeedbackAlertParams, feedbackAlertTemplate } from "./feedback-alert-template.ts";
export { type AppLiveParams, appReleaseTemplate } from "./app-release-template.ts";
export { renderTemplate, templates, type TemplateSlug } from "./template-registry.ts";
