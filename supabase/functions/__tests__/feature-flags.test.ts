/**
 * Vendor-neutral flag evaluation tests (t_dc34606b).
 *
 * Pins three contracts:
 *  1. `SupabaseFlagProvider` maps the `get_user_feature_flags` envelope onto
 *     `FlagResolution`s and surfaces backend failures as `FlagProviderError`
 *     — the `feature_flags` table stays the source of truth, the provider
 *     adds no evaluation logic.
 *  2. `FlagClient.booleanValue` never throws (OpenFeature semantics):
 *     provider failure or unknown flag → caller default with `reason:
 *     "ERROR"`; `resolveAll` stays strict for transports that must 5xx.
 *  3. The `api-v1-feature-flags` handler wire is unchanged by the refactor:
 *     `{flags: {<key>: {enabled, config}}, context}` plus cache headers.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";

import {
  FlagClient,
  FlagNotFoundError,
  FlagProviderError,
  type FlagRpcClient,
  SupabaseFlagProvider,
} from "../_shared/flags/index.ts";
import { cache } from "../_shared/cache.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { handleGetFeatureFlags } from "../api-v1-feature-flags/lib/handlers/flags.ts";

// --- fixtures ----------------------------------------------------------------

const ENVELOPE = {
  success: true,
  flags: {
    new_feed_algorithm: { enabled: true, config: { model: "v2" } },
    realtime_messaging: { enabled: false, config: {} },
  },
  context: { platform: "ios", appVersion: "1.2.3", userHash: 42 },
  meta: { timestamp: "2026-12-16T00:00:00Z", refreshAfter: 300, cacheTTL: 60 },
};

function stubClient(envelope: unknown, error: { message: string } | null = null) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client: FlagRpcClient = {
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      return { data: envelope, error };
    },
  };
  return { client, calls };
}

function handlerContext(
  rpc: FlagRpcClient["rpc"],
  options: { userId?: string | null; platform?: string } = {},
): HandlerContext {
  const { userId = null, platform = "ios" } = options;
  return {
    request: new Request("http://localhost/api-v1-feature-flags", {
      headers: { "X-Platform": platform, "X-App-Version": "1.2.3" },
    }),
    ctx: { requestId: "test-request" },
    userId,
    supabase: { rpc },
    body: undefined,
    query: {},
    params: {},
    headers: new Headers(),
    idempotencyKey: null,
    corsHeaders: {},
    getSecret: async () => undefined,
  } as unknown as HandlerContext;
}

// --- provider ---------------------------------------------------------------

Deno.test("SupabaseFlagProvider - maps envelope onto resolutions", async () => {
  const { client, calls } = stubClient(ENVELOPE);
  const provider = new SupabaseFlagProvider(client);

  const result = await provider.resolveAll({
    targetingKey: "user-1",
    attributes: { platform: "ios", appVersion: "1.2.3" },
  });

  assertEquals(calls.length, 1);
  assertEquals(calls[0].fn, "get_user_feature_flags");
  assertEquals(calls[0].args, {
    p_user_id: "user-1",
    p_platform: "ios",
    p_app_version: "1.2.3",
  });

  assertEquals(result.flags.new_feed_algorithm, {
    value: true,
    reason: "STATIC",
    flagMetadata: { config: { model: "v2" } },
  });
  assertEquals(result.flags.realtime_messaging.value, false);
  // context/meta stay separated for the transport's wire contract
  assertEquals(result.providerContext?.context, ENVELOPE.context);
  assertEquals(result.providerContext?.meta, ENVELOPE.meta);
});

Deno.test("SupabaseFlagProvider - RPC error becomes FlagProviderError", async () => {
  const { client } = stubClient(null, { message: "connection reset" });
  const provider = new SupabaseFlagProvider(client);

  await assertRejects(
    () => provider.resolveAll({}),
    FlagProviderError,
    "connection reset",
  );
});

Deno.test("SupabaseFlagProvider - malformed payload becomes FlagProviderError", async () => {
  const { client } = stubClient({ success: true });
  const provider = new SupabaseFlagProvider(client);

  await assertRejects(
    () => provider.resolveAll({}),
    FlagProviderError,
    "unexpected payload",
  );
});

Deno.test("SupabaseFlagProvider - resolveBoolean unknown flag throws FlagNotFoundError", async () => {
  const { client } = stubClient(ENVELOPE);
  const provider = new SupabaseFlagProvider(client);

  await assertRejects(
    () => provider.resolveBoolean("does_not_exist", {}),
    FlagNotFoundError,
  );
  // known flag resolves through the batch path
  const resolution = await provider.resolveBoolean("new_feed_algorithm", {});
  assertEquals(resolution.value, true);
});

// --- client -----------------------------------------------------------------

Deno.test("FlagClient - booleanValue resolves known flag", async () => {
  const { client } = stubClient(ENVELOPE);
  const flagClient = new FlagClient(new SupabaseFlagProvider(client));

  const resolution = await flagClient.booleanValue("new_feed_algorithm", {}, false);
  assertEquals(resolution.value, true);
  assertEquals(resolution.reason, "STATIC");
});

Deno.test("FlagClient - booleanValue never throws: provider error yields default + ERROR", async () => {
  const { client } = stubClient(null, { message: "down" });
  const flagClient = new FlagClient(new SupabaseFlagProvider(client));

  const resolution = await flagClient.booleanValue("any_flag", {}, true);
  assertEquals(resolution, {
    value: true,
    reason: "ERROR",
    errorCode: "PROVIDER_ERROR",
  });
});

Deno.test("FlagClient - booleanValue unknown flag yields default + FLAG_NOT_FOUND", async () => {
  const { client } = stubClient(ENVELOPE);
  const flagClient = new FlagClient(new SupabaseFlagProvider(client));

  const resolution = await flagClient.booleanValue("ghost", {}, false);
  assertEquals(resolution.value, false);
  assertEquals(resolution.reason, "ERROR");
  assertEquals(resolution.errorCode, "FLAG_NOT_FOUND");
});

Deno.test("FlagClient - resolveAll stays strict (propagates provider errors)", async () => {
  const { client } = stubClient(null, { message: "down" });
  const flagClient = new FlagClient(new SupabaseFlagProvider(client));

  await assertRejects(() => flagClient.resolveAll({}), FlagProviderError);
});

Deno.test("FlagClient - works with a non-Supabase provider (vendor-neutral)", async () => {
  const staticProvider = {
    name: "static",
    resolveAll: async () => ({
      flags: {
        demo: { value: true, reason: "STATIC" as const },
      },
    }),
    resolveBoolean: async (flagKey: string) => ({
      value: flagKey === "demo",
      reason: "STATIC" as const,
    }),
  };
  const flagClient = new FlagClient(staticProvider);

  const resolution = await flagClient.booleanValue("demo", {}, false);
  assertEquals(resolution.value, true);
  assertEquals(resolution.reason, "STATIC");
});

// --- handler wire parity ------------------------------------------------------

Deno.test("api-v1-feature-flags handler - wire shape unchanged by refactor", async () => {
  cache.clear();
  const { client } = stubClient(ENVELOPE);
  const ctx = handlerContext(client.rpc.bind(client));

  const response = await handleGetFeatureFlags(ctx);
  assertEquals(response.status, 200);
  const body = await response.json() as {
    data: {
      flags: Record<string, { enabled: boolean; config: Record<string, unknown> }>;
      context: Record<string, unknown>;
    };
  };

  assertEquals(body.data.flags, {
    new_feed_algorithm: { enabled: true, config: { model: "v2" } },
    realtime_messaging: { enabled: false, config: {} },
  });
  assertEquals(body.data.context, ENVELOPE.context);

  // second call is a cache hit with the identical payload
  const second = await handleGetFeatureFlags(
    handlerContext(() => {
      throw new Error("cache miss must not re-call the RPC");
    }),
  );
  const secondBody = await second.json() as { data: typeof body.data };
  assertEquals(secondBody.data, body.data);
  cache.clear();
});

Deno.test("api-v1-feature-flags handler - RPC failure surfaces as ServerError", async () => {
  cache.clear();
  const { client } = stubClient(null, { message: "down" });
  const ctx = handlerContext(client.rpc.bind(client));

  await assertRejects(
    () => handleGetFeatureFlags(ctx),
    Error,
    "Failed to retrieve feature flags",
  );
  cache.clear();
});

Deno.test("api-v1-feature-flags handler - anonymous request passes null user", async () => {
  cache.clear();
  const { client, calls } = stubClient(ENVELOPE);
  const ctx = handlerContext(client.rpc.bind(client), { userId: null });

  const response = await handleGetFeatureFlags(ctx);
  assert(response.status === 200);
  assertEquals(calls[0].args.p_user_id, null);
  cache.clear();
});
