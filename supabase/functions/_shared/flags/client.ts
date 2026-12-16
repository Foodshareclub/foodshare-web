/**
 * Vendor-neutral flag evaluation client.
 *
 * OpenFeature-style surface over a {@link FlagProvider}:
 * - `resolveAll` — strict batch path; provider failures propagate. For
 *   transports that must answer 5xx when the flag service is down instead
 *   of silently serving defaults (the `api-v1-feature-flags` handler).
 * - `booleanValue` — never throws; a failed or unknown flag resolves to the
 *   caller's `defaultValue` with `reason: "ERROR"` and an `errorCode`
 *   (`PROVIDER_ERROR` / `FLAG_NOT_FOUND`). For feature-gating call sites
 *   where a safe default is better than an exception.
 */

import {
  type FlagEvaluationContext,
  type FlagEvaluationResult,
  type FlagProvider,
  type FlagResolution,
} from "./types.ts";
import { FlagNotFoundError } from "./errors.ts";

export class FlagClient {
  readonly provider: FlagProvider;

  constructor(provider: FlagProvider) {
    this.provider = provider;
  }

  /** Strict batch evaluation: provider errors propagate to the caller. */
  resolveAll(
    context: FlagEvaluationContext,
  ): Promise<FlagEvaluationResult> {
    return this.provider.resolveAll(context);
  }

  /**
   * OpenFeature-style single-flag evaluation. Never throws: provider
   * failure or an unknown flag yields `defaultValue` with `reason: "ERROR"`.
   */
  async booleanValue(
    flagKey: string,
    context: FlagEvaluationContext,
    defaultValue: boolean,
  ): Promise<FlagResolution<boolean>> {
    try {
      return await this.provider.resolveBoolean(flagKey, context);
    } catch (error) {
      return {
        value: defaultValue,
        reason: "ERROR",
        errorCode: error instanceof FlagNotFoundError ? "FLAG_NOT_FOUND" : "PROVIDER_ERROR",
      };
    }
  }
}
