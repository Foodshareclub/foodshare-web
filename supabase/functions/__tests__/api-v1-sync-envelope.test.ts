/**
 * Envelope contract test for the `api-v1-sync` edge function.
 *
 * `api-v1-sync` is a user-authenticated delta-sync endpoint
 * (`requireAuth: true`, `csrf: true`). Unlike the service-credentialed
 * `api-v1-partner-lacf-sync`, its gate is a Supabase user Bearer resolved via
 * `/auth/v1/user`, and the factory enforces CSRF *before* auth on mutation
 * methods. This test pins the envelope contract that offline clients depend on:
 *
 *   1. Anonymous caller on a GET route  -> 401 AUTHENTICATION_ERROR envelope.
 *   2. Forged/invalid Bearer            -> 401 (never a silent anon fallback).
 *   3. Authenticated, unsupported route (GET /sync root)
 *                                       -> 400 VALIDATION_ERROR envelope.
 *   4. Authenticated, schema-violating body (POST /sync, empty tables)
 *                                       -> 400 VALIDATION_ERROR envelope.
 *
 * The entrypoint calls `Deno.serve` at module scope and exports no handlers,
 * so — as in `telegram-bot-service-auth.test.ts` — it is loaded in a child
 * process with `Deno.serve` stubbed, capturing the handler the real
 * `createAPIHandler` pipeline builds. In-process stubbing would leak the serve
 * override into every other test that imports an entrypoint.
 */

import { assertEquals } from "@std/assert";

Deno.test(
  "api-v1-sync envelope: rejects anonymous/bad-token, validates schema, error envelope",
  async () => {
    const entrypoint = new URL(
      "../api-v1-sync/index.ts",
      import.meta.url,
    ).href;
    const config = new URL("../deno.json", import.meta.url).pathname;

    const code = `
      import { assertEquals } from "@std/assert";
      Deno.env.set("SUPABASE_URL", "http://127.0.0.1:9876");
      Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");
      Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-admin-key-0001");

      let handler;
      Deno.serve = (fn) => { handler = fn; };

      // Auth stance is switched per-scenario. "anon"/"bad" make
      // /auth/v1/user reject; "valid" returns a user so the route runs.
      globalThis.__authMode = "anon";
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/rest/v1/rpc/get_vault_secret") {
          // Vault absent everywhere: the function falls back to env.
          return Response.json(null);
        }
        if (url.pathname.endsWith("/auth/v1/user")) {
          if (globalThis.__authMode === "valid") {
            return Response.json({
              user: {
                id: "11111111-1111-1111-1111-111111111111",
                email: "sync-test@example.com",
                role: "authenticated",
              },
            });
          }
          return Response.json({ code: "bad_jwt", msg: "stub" }, { status: 401 });
        }
        // Any delta-sync table read (only reached on a fully valid request).
        if (url.pathname.includes("/rest/v1/")) {
          return Response.json([]);
        }
        throw new Error("unexpected fetch: " + url.toString());
      };

      await import(${JSON.stringify(entrypoint)});

      const base = "http://functions:9000/api-v1-sync";

      // 1. Anonymous GET /sync/status -> 401 authentication envelope.
      globalThis.__authMode = "anon";
      let response = await handler(new Request(base + "/status", { method: "GET" }));
      assertEquals(response.status, 401);
      let body = await response.text();
      assertEquals(body.includes("AUTHENTICATION_ERROR"), true);

      // 2. Invalid Bearer -> 401, never a silent anon fallback.
      response = await handler(new Request(base + "/status", {
        method: "GET",
        headers: { Authorization: "Bearer ***" },
      }));
      assertEquals(response.status, 401);

      // 3. Authenticated, unsupported route (GET /sync root) -> 400 envelope.
      //    A Bearer token is required for the factory to reach /auth/v1/user;
      //    __authMode=valid makes the stub return a user for that token.
      globalThis.__authMode = "valid";
      response = await handler(new Request(base, {
        method: "GET",
        headers: { Authorization: "Bearer ***" },
      }));
      assertEquals(response.status, 400);
      body = await response.text();
      assertEquals(body.includes("VALIDATION_ERROR"), true);

      // 4. Authenticated, schema-violating body -> 400 VALIDATION_ERROR.
      //    tables:[] violates the min(1) constraint in syncRequestSchema.
      response = await handler(new Request(base, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer ***",
        },
        body: JSON.stringify({ tables: [] }),
      }));
      assertEquals(response.status, 400);
      body = await response.text();
      assertEquals(body.includes("VALIDATION_ERROR"), true);
    `;

    // Child-process Deno.serve-stub, mirroring telegram-bot-service-auth.test.ts:
    // `deno eval` the child module against the functions import map.
    const result = await new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        "--allow-all",
        "--no-check",
        "--config",
        config,
        code,
      ],
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      result.code,
      0,
      new TextDecoder().decode(result.stderr) +
        new TextDecoder().decode(result.stdout),
    );
  },
);
