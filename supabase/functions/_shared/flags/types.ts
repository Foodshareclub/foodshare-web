/**
 * Vendor-neutral feature flag evaluation types.
 *
 * OpenFeature-style contracts (t_dc34606b): a {@link FlagClient} evaluates
 * flags through a pluggable {@link FlagProvider}; the estate's source of
 * truth is the `feature_flags` Postgres table, served by the
 * `get_user_feature_flags` RPC (see `supabase-provider.ts`). The interface
 * itself names no vendor: a different provider (static config, a future SaaS)
 * can be swapped in without touching call sites.
 *
 * Resolution reasons follow the OpenFeature spec subset that matters here:
 * - `STATIC`          — provider resolved the value deterministically
 * - `DEFAULT`         — flag unknown to the provider; caller default applied
 * - `TARGETING_MATCH` — value came from segment/targeting rules
 * - `SPLIT`           — value came from a percentage rollout/split
 * - `ERROR`           — provider failed; caller default applied
 */

/** How a flag value was resolved. OpenFeature reason-code subset. */
export type ResolutionReason =
  | "STATIC"
  | "DEFAULT"
  | "TARGETING_MATCH"
  | "SPLIT"
  | "ERROR";

/**
 * Evaluation context: who/what is asking. `targetingKey` is the stable
 * identity used for rollout bucketing (the user id); `attributes` carries
 * targeting dimensions (platform, app version, segments...).
 */
export interface FlagEvaluationContext {
  /** Stable identity for deterministic rollout bucketing (e.g. user id). */
  targetingKey?: string;
  /** Targeting dimensions; provider-defined, opaque to the client. */
  attributes?: Record<string, unknown>;
}

/**
 * One flag's resolved value plus how it was resolved. `flagMetadata`
 * carries provider-defined extras (for the Supabase provider: the flag's
 * `config` jsonb).
 */
export interface FlagResolution<T = boolean> {
  value: T;
  reason: ResolutionReason;
  /** Machine-readable failure code, set when `reason` is `ERROR`. */
  errorCode?: string;
  flagMetadata?: Record<string, unknown>;
}

/**
 * Batch evaluation result. `flags` is keyed by flag key; `providerContext`
 * is an opaque provider passthrough the transport layer may need (the
 * Supabase provider uses it for the RPC envelope's `context`/`meta`).
 */
export interface FlagEvaluationResult {
  flags: Record<string, FlagResolution<boolean>>;
  providerContext?: Record<string, unknown>;
}

/**
 * A flag evaluation backend. Implementations map the vendor-neutral
 * contract onto their source of truth; the estate's source of truth is the
 * `feature_flags` table via `SupabaseFlagProvider`.
 */
export interface FlagProvider {
  /** Provider name, for logs and diagnostics. */
  readonly name: string;
  /** Resolve every flag for one evaluation context. */
  resolveAll(
    context: FlagEvaluationContext,
  ): Promise<FlagEvaluationResult>;
  /**
   * Resolve a single flag. Default: filter `resolveAll`. Providers with a
   * per-flag endpoint may override.
   */
  resolveBoolean(
    flagKey: string,
    context: FlagEvaluationContext,
  ): Promise<FlagResolution<boolean>>;
}
