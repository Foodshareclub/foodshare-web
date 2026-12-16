/**
 * Supabase-backed flag provider — the estate's source of truth.
 *
 * Evaluates against the `feature_flags` table through the existing
 * `get_user_feature_flags` RPC, which applies the authoritative resolution
 * chain (per-user override → enabled → deterministic rollout hash →
 * platform → min app version → segments) and drops expired flags. This
 * provider adds no evaluation logic of its own: it maps the RPC envelope
 * onto the vendor-neutral {@link FlagResolution} contract, so call sites
 * never touch Supabase types and the table stays the single source.
 *
 * Resolution reason is `STATIC`: the RPC resolves targeting and rollouts
 * internally but does not report per-flag rule provenance. Finer reasons
 * (SPLIT / TARGETING_MATCH) would require the RPC to surface them — a
 * deliberate non-goal here (no schema change).
 */

import { FlagNotFoundError, FlagProviderError } from "./errors.ts";
import type {
  FlagEvaluationContext,
  FlagEvaluationResult,
  FlagProvider,
  FlagResolution,
} from "./types.ts";

/**
 * Minimal RPC surface the provider needs — structural, so any client
 * (request-scoped SupabaseClient in production, a stub in tests) satisfies
 * it without importing Supabase types.
 */
export interface FlagRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/** Shape of the `get_user_feature_flags` RPC payload. */
interface FlagsRpcEnvelope {
  success: boolean;
  flags: Record<string, { enabled: boolean; config?: Record<string, unknown> }>;
  context?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

function isEnvelope(value: unknown): value is FlagsRpcEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.flags === "object" && candidate.flags !== null;
}

export class SupabaseFlagProvider implements FlagProvider {
  readonly name = "supabase-feature-flags";

  private readonly client: FlagRpcClient;

  constructor(client: FlagRpcClient) {
    this.client = client;
  }

  async resolveAll(
    context: FlagEvaluationContext,
  ): Promise<FlagEvaluationResult> {
    const { data, error } = await this.client.rpc(
      "get_user_feature_flags",
      {
        p_user_id: context.targetingKey ?? null,
        p_platform: (context.attributes?.platform as string) ?? "unknown",
        p_app_version: (context.attributes?.appVersion as string) ?? null,
      },
    );

    if (error) {
      throw new FlagProviderError(this.name, error.message);
    }
    if (!isEnvelope(data)) {
      throw new FlagProviderError(
        this.name,
        "get_user_feature_flags returned an unexpected payload",
      );
    }

    const flags: Record<string, FlagResolution<boolean>> = {};
    for (const [key, entry] of Object.entries(data.flags)) {
      flags[key] = {
        value: entry.enabled === true,
        reason: "STATIC",
        flagMetadata: { config: entry.config ?? {} },
      };
    }

    return {
      flags,
      // Keep the envelope's context/meta separated so transports can
      // reproduce their wire contract (response `context`, cache hints).
      providerContext: {
        context: data.context ?? {},
        meta: data.meta ?? {},
      },
    };
  }

  async resolveBoolean(
    flagKey: string,
    context: FlagEvaluationContext,
  ): Promise<FlagResolution<boolean>> {
    const { flags } = await this.resolveAll(context);
    const resolution = flags[flagKey];
    if (!resolution) {
      // Unknown or expired flag: the RPC omits it. Callers get their
      // default via FlagClient.booleanValue (reason ERROR / FLAG_NOT_FOUND).
      throw new FlagNotFoundError(flagKey);
    }
    return resolution;
  }
}
