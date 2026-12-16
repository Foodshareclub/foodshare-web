/**
 * Vendor-neutral feature flag evaluation (t_dc34606b).
 *
 * OpenFeature-style contracts over the estate's `feature_flags` table:
 * `FlagClient` + `FlagProvider` + `FlagResolution` are vendor-neutral;
 * `SupabaseFlagProvider` is the estate's source-of-truth adapter over the
 * `get_user_feature_flags` RPC.
 */

export * from "./types.ts";
export * from "./errors.ts";
export { FlagClient } from "./client.ts";
export { type FlagRpcClient, SupabaseFlagProvider } from "./supabase-provider.ts";
