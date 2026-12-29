"use server";

/**
 * Onboarding nudge server actions.
 *
 * Opt-out persists into profiles.notification_preferences (schemaless jsonb,
 * no migration): the key `onboarding_nudge_opt_out` is merged without
 * touching the notification keys other surfaces own.
 *
 * Completion measurement reuses completeOnboardingAction (profile.ts), which
 * sets profiles.onboarding_completed — the state-flag proxy the onboarding
 * funnel measurement (t_08666d7e) sanctioned. Event-level tracking stays
 * blocked on the user_events partition gap (follow-up card).
 */

import { ONBOARDING_NUDGE_OPT_OUT_KEY } from "@/lib/onboarding/checklist";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { createActionLogger } from "@/lib/structured-logger";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

async function verifyAuth() {
  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    return { error: "You must be logged in", supabase: null, user: null };
  }
  return { error: null, supabase, user };
}

/**
 * Set or clear the onboarding-nudge opt-out for the signed-in user.
 * Read-modify-write on the jsonb column; other keys are preserved.
 */
export async function setOnboardingNudgeOptOut(optedOut: boolean): Promise<ServerActionResult<void>> {
  const logger = await createActionLogger("setOnboardingNudgeOptOut");
  try {
    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    const { data: profile, error: readError } = await supabase
      .from("profiles")
      .select("notification_preferences")
      .eq("id", user.id)
      .single();

    if (readError) {
      logger.error("Failed to read notification preferences", readError as Error);
      return serverActionError(readError.message, "DATABASE_ERROR");
    }

    const current = (profile?.notification_preferences ?? {}) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...current };
    if (optedOut) {
      merged[ONBOARDING_NUDGE_OPT_OUT_KEY] = true;
    } else {
      delete merged[ONBOARDING_NUDGE_OPT_OUT_KEY];
    }

    const { error: updateError } = await supabase
      .from("profiles")
      .update({ notification_preferences: merged })
      .eq("id", user.id);

    if (updateError) {
      logger.error("Failed to update notification preferences", updateError as Error);
      return serverActionError(updateError.message, "DATABASE_ERROR");
    }

    revalidatePath("/", "layout");
    logger.info(optedOut ? "Onboarding nudge opted out" : "Onboarding nudge opted in");
    return successVoid();
  } catch (error) {
    logger.error("Error in setOnboardingNudgeOptOut", error as Error);
    return serverActionError("Failed to update nudge preference", "INTERNAL_ERROR");
  }
}
