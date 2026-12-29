/**
 * AI kill switches (t_e1ef9266, F-1 of AI_SAFETY_INCIDENT_RUNBOOK_2026-12-18).
 *
 * Two independent rows in feature_flags gate the estate's AI surfaces:
 *   - ai_cover_generation_enabled: both cover-generation primitives
 *     (generateListingCover / Z.ai, generateCoverImage / HuggingFace).
 *   - ai_moderation_enabled: the moderation verdict router (DB-side — the
 *     trigger reads feature_flags through public.ai_feature_enabled; see
 *     migration 20261218040000_ai_kill_switch_feature_flags.sql).
 *
 * Semantics — deliberately different from user-facing flag delivery via
 * get_user_feature_flags: a kill switch is GLOBAL. No rollout bucketing, no
 * user context, no platform targeting; the row's enabled state is the whole
 * story. Every read FAILS CLOSED: missing row, expired row, or any error
 * means disabled. For cover generation that degrades to the deterministic
 * catalog/title-card floor; for moderation the trigger no-ops and verdicts
 * stay in the human queue (the D3 direction).
 *
 * Operators flip the switches with SQL (runbook lever C5); no deploy needed.
 * The flags are visible through the existing feature-flag surface
 * (api-v1-feature-flags) — state only, no secrets.
 */
import { logger } from "./logger.ts";
import { getSupabaseClient } from "./supabase.ts";

export const AI_COVER_GENERATION_FLAG = "ai_cover_generation_enabled";
export const AI_MODERATION_FLAG = "ai_moderation_enabled";

/** Test/eval seam: pins the flag state without a database read. */
export type KillSwitchCheck = () => Promise<boolean>;

/**
 * Reads one kill-switch row from feature_flags. Never throws: any failure
 * (missing row, expired row, client error, thrown error) resolves to
 * `false` — disabled — and is logged for the incident record.
 */
export async function isAiFeatureEnabled(
  flagKey: string,
  check?: KillSwitchCheck,
): Promise<boolean> {
  if (check) {
    try {
      return (await check()) === true;
    } catch (error) {
      logger.error("AI kill-switch check failed; failing closed", {
        flagKey,
        detail: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }
  try {
    const { data, error } = await getSupabaseClient()
      .from("feature_flags")
      .select("enabled, expires_at")
      .eq("flag_key", flagKey)
      .maybeSingle();
    if (error) {
      logger.error("AI kill-switch flag read failed; failing closed", {
        flagKey,
        detail: error.message,
      });
      return false;
    }
    if (!data) {
      logger.error("AI kill-switch flag row missing; failing closed", { flagKey });
      return false;
    }
    if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) {
      logger.error("AI kill-switch flag row expired; failing closed", { flagKey });
      return false;
    }
    return data.enabled === true;
  } catch (error) {
    logger.error("AI kill-switch flag read threw; failing closed", {
      flagKey,
      detail: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export function isAiCoverGenerationEnabled(check?: KillSwitchCheck): Promise<boolean> {
  return isAiFeatureEnabled(AI_COVER_GENERATION_FLAG, check);
}
