import { getOnboardingNudgeData } from "@/lib/data/onboarding-nudge";
import { OnboardingChecklistNudge } from "@/components/onboarding/OnboardingChecklistNudge";

/**
 * Server wrapper for the onboarding nudge: fetches the member's checklist
 * state + A/B variant and renders the client checklist only for the
 * treatment arm (not opted out). Renders nothing for guests, control arm,
 * opted-out members, and on data-read failure.
 */
export async function OnboardingChecklistNudgeServer() {
  const data = await getOnboardingNudgeData();
  if (!data || !data.render) return null;
  return <OnboardingChecklistNudge initialState={data.state} />;
}
