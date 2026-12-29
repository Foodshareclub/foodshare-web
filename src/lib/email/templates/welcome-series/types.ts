/**
 * Shared email template type contract.
 * Moved verbatim from welcome-series.ts (t_d0ae83ae).
 */

export interface EmailTemplateDefinition {
  name: string;
  slug: string;
  subject: string;
  html_content: string;
  plain_text_content: string;
  category: "automation" | "transactional" | "marketing" | "system";
  variables: string[];
}
