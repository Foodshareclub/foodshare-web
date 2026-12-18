import "server-only";

/**
 * Onboarding checklist data layer.
 *
 * Reads the three funnel-stage signals (t_08666d7e: S2 name, S3 location,
 * S5 first post) plus the nudge opt-out flag, all through the caller's
 * session-scoped client (RLS limits every read to the owner's rows).
 */

import {
  type ChecklistState,
  deriveChecklistState,
  resolveNudgeVariant,
  shouldRenderNudge,
} from "@/lib/onboarding/checklist";
import { createClient } from "@/lib/supabase/server";

export interface OnboardingNudgeData {
  state: ChecklistState;
  /** 0 = control (no nudge), 1 = treatment (nudge eligible). */
  variant: 0 | 1;
  render: boolean;
}

/**
 * Build the nudge view for the signed-in user, or null when there is no
 * session. Never throws: a failed read degrades to "no nudge" so the home
 * page render is never blocked by analytics-adjacent data.
 */
export async function getOnboardingNudgeData(): Promise<OnboardingNudgeData | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;

    const [profileResult, addressResult, postResult] = await Promise.all([
      supabase
        .from("profiles")
        .select("first_name,nickname,second_name,notification_preferences,onboarding_completed")
        .eq("id", user.id)
        .single(),
      supabase.from("user_addresses").select("id", { count: "exact", head: true }).eq("profile_id", user.id),
      supabase.from("posts").select("id", { count: "exact", head: true }).eq("profile_id", user.id),
    ]);

    if (profileResult.error || !profileResult.data) return null;
    const profile = profileResult.data as {
      first_name: string | null;
      nickname: string | null;
      second_name: string | null;
      notification_preferences: Record<string, unknown> | null;
      onboarding_completed: boolean;
    };

    const state = deriveChecklistState({
      firstName: profile.first_name ?? null,
      nickname: profile.nickname ?? null,
      secondName: profile.second_name ?? null,
      addressCount: addressResult.count ?? 0,
      postCount: postResult.count ?? 0,
      notificationPreferences: profile.notification_preferences ?? null,
      onboardingCompleted: Boolean(profile.onboarding_completed),
    });

    const variant = resolveNudgeVariant(user.id);
    return { state, variant, render: shouldRenderNudge(state, variant) };
  } catch {
    return null;
  }
}
