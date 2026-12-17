/**
 * OAuth signup context capture edge tests.
 *
 * The Kong plugin calls POST /api-v1-auth/oauth-context with a service bearer.
 * These tests cover schema validation, service auth, IP sanitisation and RPC
 * payloads without touching the network.
 */

import { assertEquals, assertRejects } from "@std/assert";
import { handleOAuthContextCapture } from "../api-v1-auth/lib/oauth-context.ts";
import { oauthContextSchema } from "../api-v1-auth/lib/schemas.ts";
import { AppError, ForbiddenError } from "../_shared/errors.ts";
import type { AuthContext } from "../api-v1-auth/lib/types.ts";

const SERVICE_KEY = "test-service-role-key";
const VALID_STATE = "3f0c2f0e-6a5f-4e7d-9a2c-1b8d4e6f7a90";

function withServiceEnv(run: () => Promise<void>): Promise<void> {
  const previous = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  return run().finally(() => {
    if (previous === undefined) Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    else Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", previous);
  });
}

function authContext(
  rpc: (fn: string, params: Record<string, unknown>) => Promise<unknown>,
  headers: Record<string, string> = { authorization: `Bearer ${SERVICE_KEY}` },
): AuthContext {
  return {
    supabase: { rpc } as unknown as AuthContext["supabase"],
    requestId: "oauth-capture-test",
    corsHeaders: { "Access-Control-Allow-Origin": "*" },
    clientIp: null,
    request: new Request("https://api.foodshare.club/functions/v1/api-v1-auth/oauth-context", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
    }),
  };
}

Deno.test("oauthContextSchema: accepts callback state or id-token provider and rejects invalid payloads", () => {
  assertEquals(
    oauthContextSchema.parse({ state: VALID_STATE }).state,
    VALID_STATE,
  );
  assertEquals(
    oauthContextSchema.parse({
      provider: "google",
      subject: "sub-123",
      client_ip: "8.8.8.8",
      user_agent: "Mozilla/5.0",
    }).provider,
    "google",
  );
  assertEquals(oauthContextSchema.safeParse({}).success, false);
  assertEquals(oauthContextSchema.safeParse({ state: "not-a-uuid" }).success, false);
  assertEquals(
    oauthContextSchema.safeParse({ provider: "Google" }).success,
    false,
  );
  assertEquals(
    oauthContextSchema.safeParse({ subject: "sub-without-provider" }).success,
    false,
  );
  assertEquals(
    oauthContextSchema.safeParse({
      provider: "apple",
      user_agent: "x".repeat(501),
    }).success,
    false,
  );
});

Deno.test("handleOAuthContextCapture: requires service auth", async () => {
  await withServiceEnv(async () => {
    let called = false;
    const ctx = authContext(
      () => {
        called = true;
        return Promise.resolve({ data: "id", error: null });
      },
      {},
    );
    await assertRejects(
      () => handleOAuthContextCapture({ state: VALID_STATE }, ctx),
      ForbiddenError,
    );
    assertEquals(called, false);
  });
});

Deno.test("handleOAuthContextCapture: records callback state with sanitized IP and User-Agent", async () => {
  await withServiceEnv(async () => {
    let invocation: { fn: string; params: Record<string, unknown> } | null = null;
    const userAgent = "Mozilla/5.0 (Macintosh) Chrome/126.0.0.0 Safari/537.36";
    const response = await handleOAuthContextCapture(
      {
        state: VALID_STATE.toUpperCase(),
        client_ip: " 8.8.8.8 ",
        user_agent: `  ${userAgent}\n`,
      },
      authContext((fn, params) => {
        invocation = { fn, params };
        return Promise.resolve({ data: "context-id", error: null });
      }),
    );
    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(body.success, true);
    assertEquals(body.data.captured, true);
    assertEquals(invocation, {
      fn: "record_oauth_signup_context",
      params: {
        p_state: VALID_STATE.toLowerCase(),
        p_provider: null,
        p_subject: null,
        p_client_ip: "8.8.8.8",
        p_user_agent: userAgent,
      },
    });
  });
});

Deno.test("handleOAuthContextCapture: records id-token provider/subject and drops an invalid IP", async () => {
  await withServiceEnv(async () => {
    let invocation: { fn: string; params: Record<string, unknown> } | null = null;
    const response = await handleOAuthContextCapture(
      {
        provider: "apple",
        subject: " 001234.abcdef.0001  ",
        client_ip: "not-an-ip",
        user_agent: "FoodShare/9.9.9",
      },
      authContext((fn, params) => {
        invocation = { fn, params };
        return Promise.resolve({ data: "context-id", error: null });
      }),
    );
    assertEquals(response.status, 200);
    assertEquals(invocation, {
      fn: "record_oauth_signup_context",
      params: {
        p_state: null,
        p_provider: "apple",
        p_subject: "001234.abcdef.0001",
        p_client_ip: null,
        p_user_agent: "FoodShare/9.9.9",
      },
    });
  });
});

Deno.test("handleOAuthContextCapture: returns a 500 AppError when the RPC fails", async () => {
  await withServiceEnv(async () => {
    await assertRejects(
      () =>
        handleOAuthContextCapture(
          { state: VALID_STATE, client_ip: "8.8.8.8" },
          authContext(() =>
            Promise.resolve({
              data: null,
              error: { message: "database unavailable" },
            })
          ),
        ),
      AppError,
      "Could not record OAuth signup context",
    );
  });
});
