/**
 * The welcome series aggregate (welcomeSeriesTemplates).
 * Moved verbatim from welcome-series.ts (t_d0ae83ae).
 */

import type { EmailTemplateDefinition } from "./types";
import { welcomeTemplate } from "./welcome";
import { completeProfileTemplate } from "./complete-profile";
import { testerRecruitmentTemplate } from "./tester-recruitment";
import { firstShareTipsTemplate } from "./first-share-tips";
import { communityHighlightsTemplate } from "./community-highlights";
import { volunteerRecruitmentTemplate } from "./volunteer-recruitment";
import { monthlyImpactDigestTemplate } from "./monthly-impact-digest";
import { milestoneCelebrationTemplate } from "./milestone-celebration";
import { welcomeNeighborhoodTemplate } from "./welcome-neighborhood";
import { reengagementTemplate } from "./reengagement";

// ============================================================================
// ALL TEMPLATES
// ============================================================================
export const welcomeSeriesTemplates: EmailTemplateDefinition[] = [
  welcomeTemplate,
  completeProfileTemplate,
  testerRecruitmentTemplate,
  firstShareTipsTemplate,
  communityHighlightsTemplate,
  volunteerRecruitmentTemplate,
  monthlyImpactDigestTemplate,
  milestoneCelebrationTemplate,
  welcomeNeighborhoodTemplate,
  reengagementTemplate,
];
