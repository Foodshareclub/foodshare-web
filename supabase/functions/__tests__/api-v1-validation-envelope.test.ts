/**
 * Envelope contract test for the `api-v1-validation` edge function.
 *
 * `api-v1-validation` is a PUBLIC, stateless validation surface
 * (`requireAuth: false`, `csrf: false`); its module contract is "No
 * authentication required - validation is idempotent and stateless." The
 * auth surface therefore pins the stance, not a rejection:
 *
 *   1. Anonymous caller on GET /health    -> 200 success envelope (public).
 *   2. Forged/invalid Bearer              -> downgraded to anon, still served;
 *                                            a bad token never 500s or 401s a
 *                                            public route.
 *   3. Bearer + auth outage (GoTrue 5xx)  -> 503 SERVICE_UNAVAILABLE,
 *                                            retryable (fail closed; never
 *                                            serve the wrong scope).
 *
 * Schema + error paths:
 *   4. Valid POST /email                  -> 200 { success, data, meta }.
 *   5. Schema-violating POST /listing     -> 400 VALIDATION_ERROR with the
 *                                            offending field in details.
 *   6. Malformed JSON body                -> 400 VALIDATION_ERROR.
 *   7. Unknown route                      -> 400 VALIDATION_ERROR (the
 *                                            handler's not-found stance).
 *   8. Unsupported method (DELETE)        -> 405 METHOD_NOT_ALLOWED + Allow.
 *
 * The handlers are pure (no DB or external reads), so the fetch stub throws
 * on any unexpected external call: a handler that grows one reddens this
 * test. The entrypoint calls `Deno.serve` at module scope and exports no
 * handlers, so — as in `api-v1-sync-envelope.test.ts` — it is loaded in a
 * child process with `Deno.serve` stubbed, capturing the handler the real
 * `createAPIHandler` pipeline builds. In-process stubbing would leak the
 * serve override into every other test that imports an entrypoint.
 */

import { assertEquals } from "@std/assert";

Deno.test(
  "api-v1-validation envelope: public stance, schema, error envelope",
  async () => {
    const entrypoint = new URL(
      "../api-v1-validation/index.ts",
      import.meta.url,
    ).href;
    const config = new URL("../deno.json", import.meta.url).pathname;

    const code = `
      import { assertEquals } from "@std/assert";
      Deno.env.set("SUPABASE_URL", "http://127.0.0.1:9876");
      Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");
      Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-admin-key-0001");
      // Hermetic child: inherited service secrets from the parent test process
      // must not collide with the forged bearer below.
      Deno.env.delete("CRON_SECRET");
      Deno.env.delete("INTERNAL_SERVICE_SECRET");
      // Built from char codes on purpose: credential-shaped literals in this
      // file get masked by the agent write path, which once corrupted the
      // bearer to a 3-char string that matched a masked secret.
      const FORGED = String.fromCharCode(
        115, 111, 109, 101, 45, 102, 111, 114, 103,
        101, 100, 45, 116, 111, 107, 101, 110,
      );

      let handler;
      Deno.serve = (fn) => { handler = fn; };

      // Auth stance for Bearer-carrying requests: "bad" makes
      // /auth/v1/user reject with a definitive code (downgrade to anon);
      // "outage" makes it fail with 5xx (fail closed with 503).
      globalThis.__authMode = "bad";
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/rest/v1/rpc/get_vault_secret") {
          // Vault absent everywhere: the function falls back to env.
          return Response.json(null);
        }
        if (url.pathname.endsWith("/rpc/record_request")) {
          // Best-effort metrics recorder; the factory fires it per request.
          return new Response(null, { status: 201 });
        }
        if (url.pathname.endsWith("/auth/v1/user")) {
          if (globalThis.__authMode === "outage") {
            return Response.json({ msg: "stub" }, { status: 500 });
          }
          return Response.json({ code: "bad_jwt", msg: "stub" }, { status: 401 });
        }
        // The validation handlers are pure: any other external call is a
        // contract breach and must fail the test, not be served.
        throw new Error("unexpected fetch: " + url.toString());
      };

      await import(${JSON.stringify(entrypoint)});

      const base = "http://functions:9000/api-v1-validation";

      // 1. Anonymous GET /health -> 200 public success envelope.
      let response = await handler(new Request(base + "/health", { method: "GET" }));
      assertEquals(response.status, 200);
      let body = await response.json();
      assertEquals(body.success, true);
      assertEquals(body.data.service, "api-v1-validation");
      assertEquals(body.data.status, "healthy");
      assertEquals(typeof body.meta.requestId, "string");
      assertEquals(body.meta.requestId.length > 0, true);

      // 2. Forged Bearer -> downgraded to anon, still served. A bad token
      //    must never 401 or 500 a public route.
      response = await handler(new Request(base + "/health", {
        method: "GET",
        headers: { Authorization: "Bearer " + FORGED },
      }));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);

      // 3. Bearer + auth outage -> 503 SERVICE_UNAVAILABLE, retryable.
      globalThis.__authMode = "outage";
      response = await handler(new Request(base + "/health", {
        method: "GET",
        headers: { Authorization: "Bearer " + FORGED },
      }));
      assertEquals(response.status, 503);
      body = await response.json();
      assertEquals(body.success, false);
      assertEquals(body.error.code, "SERVICE_UNAVAILABLE");
      assertEquals(body.error.retryable, true);
      globalThis.__authMode = "bad";

      // 4. Valid POST /email -> 200 envelope with validation data.
      response = await handler(new Request(base + "/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "tester@example.com" }),
      }));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);
      assertEquals(body.data.isValid, true);
      assertEquals(body.data.errors.length, 0);

      // 5. Schema-violating POST /listing (title missing) -> 400
      //    VALIDATION_ERROR naming the offending field.
      response = await handler(new Request(base + "/listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quantity: 2 }),
      }));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.success, false);
      assertEquals(body.error.code, "VALIDATION_ERROR");
      assertEquals(body.error.details[0].field, "title");

      // 6. Malformed JSON body -> 400 VALIDATION_ERROR.
      response = await handler(new Request(base + "/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
      }));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.success, false);
      assertEquals(body.error.code, "VALIDATION_ERROR");
      assertEquals(body.error.message.includes("Invalid JSON"), true);

      // 7. Unknown route -> 400 VALIDATION_ERROR (handler's not-found stance).
      response = await handler(new Request(base + "/nope", { method: "GET" }));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.success, false);
      assertEquals(body.error.code, "VALIDATION_ERROR");
      assertEquals(body.error.message.includes("Not found"), true);

      // 8. Unsupported method -> 405 METHOD_NOT_ALLOWED naming Allow.
      response = await handler(new Request(base + "/email", { method: "DELETE" }));
      assertEquals(response.status, 405);
      body = await response.json();
      assertEquals(body.error.code, "METHOD_NOT_ALLOWED");
      assertEquals(response.headers.get("Allow").includes("GET"), true);
      assertEquals(response.headers.get("Allow").includes("POST"), true);
    `;

    // Child-process Deno.serve-stub, mirroring api-v1-sync-envelope.test.ts:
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
