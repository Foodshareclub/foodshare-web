/**
 * Envelope contract test for the `api-v1-pantries` edge function.
 *
 * `api-v1-pantries` is a PUBLIC read surface (`requireAuth: false`, GET
 * only). Its auth surface is the factory's optional-auth stance, so this
 * test pins the stance the function implements — not a fabricated 401:
 *
 *   1. Anonymous caller on GET /health    -> 200 success envelope (public).
 *   2. Forged/invalid Bearer              -> downgraded to anon, still
 *                                            served; a bad token never 401s
 *                                            or 500s a public route.
 *   3. Bearer + auth outage (GoTrue 5xx)  -> 503 SERVICE_UNAVAILABLE,
 *                                            retryable (fail closed; never
 *                                            serve the wrong scope).
 *   4. Service-credential Bearer          -> verifyServiceAuth short-circuits:
 *                                            GoTrue is never consulted and the
 *                                            bearer client is kept.
 *
 * Handler branches and envelopes:
 *   5. Unsupported method (POST)          -> 405 METHOD_NOT_ALLOWED + Allow;
 *                                            the method check precedes CSRF
 *                                            and auth.
 *   6. HEAD /health                       -> 200 with the representation
 *                                            stripped (RFC 9110).
 *   7. view=directory                     -> pantry-scoped, active-only read;
 *                                            rows pass through untransformed.
 *   8. Default (no view)                  -> listProducts with postType
 *                                            pantry; paginated envelope.
 *   9. view=nearby                        -> get_nearby_posts RPC with the
 *                                            pantry filter; rows merged with
 *                                            the metadata projection.
 *  10. Nearby with no rows                -> empty success envelope; the
 *                                            metadata join is skipped.
 *
 * Error paths:
 *  11-15. Schema violations (nearby refine, incomplete cursor, lone
 *         coordinate, radius beyond the 805 km RPC cap, unknown view)
 *         -> 400 VALIDATION_ERROR.
 *  16. Directory read failure             -> unified 500 envelope. Note the
 *      wart this pins: the handler throws the plain-object PostgREST error,
 *      which the factory catch wraps in a plain Error, so the database error
 *      code does not survive — clients see INTERNAL_ERROR, never XX000.
 *
 * The entrypoint calls `Deno.serve` at module scope and exports no handlers,
 * so — as in `api-v1-sync-envelope.test.ts` and
 * `api-v1-validation-envelope.test.ts` — it is loaded in a child process
 * with `Deno.serve` stubbed, capturing the handler the real
 * `createAPIHandler` pipeline builds. In-process stubbing would leak the
 * serve override into every other test that imports an entrypoint.
 */

import { assertEquals } from "@std/assert";

Deno.test(
  "api-v1-pantries envelope: public stance, service bypass, branches, error envelope",
  async () => {
    const entrypoint = new URL(
      "../api-v1-pantries/index.ts",
      import.meta.url,
    ).href;
    const config = new URL("../deno.json", import.meta.url).pathname;

    const code = `
      import { assertEquals } from "@std/assert";
      Deno.env.set("SUPABASE_URL", "http://127.0.0.1:9876");
      Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");
      Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-admin-key-0001");
      // Hermetic child: inherited service secrets must not collide with the
      // forged bearer below.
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
      // DB stance for posts_with_location / get_nearby_posts reads.
      globalThis.__dbMode = "rows";
      globalThis.__authCalls = 0;
      globalThis.__tableCalls = 0;
      globalThis.__lastUrl = "";
      globalThis.__rpcBody = null;

      const PANTRY_ROWS = [
        { id: 11, post_name: "Pantry Eleven", post_type: "pantry" },
        { id: 12, post_name: "Pantry Twelve", post_type: "pantry" },
      ];

      globalThis.fetch = async (input, init) => {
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
          globalThis.__authCalls++;
          if (globalThis.__authMode === "outage") {
            return Response.json({ msg: "stub" }, { status: 500 });
          }
          return Response.json({ code: "bad_jwt", msg: "stub" }, { status: 401 });
        }
        if (url.pathname.endsWith("/rpc/get_nearby_posts")) {
          const rawBody = init?.body ??
            (typeof input?.text === "function" ? await input.text() : null);
          globalThis.__rpcBody = rawBody ? JSON.parse(rawBody) : null;
          if (globalThis.__dbMode === "nearby-empty") return Response.json([]);
          return Response.json([
            { id: 7, post_name: "Nearby Pantry", distance_meters: 120 },
          ]);
        }
        if (url.pathname.includes("/rest/v1/posts_with_location")) {
          globalThis.__tableCalls++;
          globalThis.__lastUrl = url.toString();
          const select = url.searchParams.get("select") ?? "";
          if (globalThis.__dbMode === "error") {
            return Response.json(
              { code: "XX000", message: "stub db failure", details: null, hint: null },
              { status: 500 },
            );
          }
          if (select.includes("metadata")) {
            return Response.json([{ id: 7, metadata: { ai_description_assisted: true } }]);
          }
          return Response.json(PANTRY_ROWS);
        }
        // Any other external call is a contract breach and must fail the
        // test, not be served.
        throw new Error("unexpected fetch: " + url.toString());
      };

      await import(${JSON.stringify(entrypoint)});

      const base = "http://functions:9000/api-v1-pantries";

      // ---- Auth boundary: requireAuth:false (public read surface). ----
      // The rejection paths this function implements are the fail-closed 503
      // below and the 405 method gate — NOT a 401 for anonymous callers.

      // 1. Anonymous GET /health -> 200 public success envelope.
      globalThis.__authMode = "bad";
      globalThis.__authCalls = 0;
      let response = await handler(new Request(base + "/health", { method: "GET" }));
      assertEquals(response.status, 200);
      let body = await response.json();
      assertEquals(body.success, true);
      assertEquals(body.data.service, "api-v1-pantries");
      assertEquals(body.data.status, "healthy");
      assertEquals(body.data.version, "1.0.0");
      assertEquals(typeof body.meta.requestId, "string");
      assertEquals(response.headers.get("X-API-Version"), "1.0.0");
      assertEquals(globalThis.__authCalls, 0); // no bearer, no GoTrue call

      // 2. Forged Bearer (GoTrue definitive rejection) -> downgraded to anon,
      //    still served. A bad token must never 401 or 500 a public route.
      globalThis.__authMode = "bad";
      response = await handler(new Request(base + "/health", {
        method: "GET",
        headers: { Authorization: "Bearer " + FORGED },
      }));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);
      assertEquals(globalThis.__authCalls > 0, true); // GoTrue was consulted

      // 3. Bearer + auth outage -> 503 SERVICE_UNAVAILABLE, retryable.
      //    Fail closed; never serve the wrong scope.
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

      // 4. Service-credential Bearer -> verifyServiceAuth short-circuits:
      //    GoTrue is never consulted and the bearer client is kept.
      globalThis.__authMode = "bad";
      const authBefore = globalThis.__authCalls;
      response = await handler(new Request(base + "/health", {
        method: "GET",
        headers: {
          Authorization: "Bearer " + Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
        },
      }));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);
      assertEquals(globalThis.__authCalls, authBefore); // no GoTrue call

      // 5. Unsupported method (POST) -> 405 METHOD_NOT_ALLOWED + Allow.
      //    The method check precedes CSRF and auth: a mutation can never
      //    reach the read handler.
      response = await handler(new Request(base, { method: "POST" }));
      assertEquals(response.status, 405);
      body = await response.json();
      assertEquals(body.success, false);
      assertEquals(body.error.code, "METHOD_NOT_ALLOWED");
      assertEquals(response.headers.get("Allow").includes("GET"), true);

      // ---- Success envelopes per handler branch. ----

      // 6. HEAD /health -> 200 with the representation stripped.
      response = await handler(new Request(base + "/health", { method: "HEAD" }));
      assertEquals(response.status, 200);
      assertEquals(await response.text(), "");

      // 7. view=directory -> pantry-scoped, active-only read; rows pass
      //    through untransformed.
      globalThis.__dbMode = "rows";
      globalThis.__tableCalls = 0;
      response = await handler(new Request(base + "/?view=directory", { method: "GET" }));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);
      assertEquals(body.data.length, 2);
      assertEquals(body.data[0].post_name, "Pantry Eleven");
      assertEquals(globalThis.__lastUrl.includes("post_type=eq.pantry"), true);
      assertEquals(globalThis.__lastUrl.includes("is_active=eq.true"), true);

      // 8. Default (no view) -> listProducts with postType pantry forced;
      //    paginated envelope with the normalized default limit.
      globalThis.__tableCalls = 0;
      response = await handler(new Request(base + "/", { method: "GET" }));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);
      assertEquals(body.data.length, 2);
      assertEquals(body.data[0].post_name, "Pantry Eleven");
      assertEquals(body.pagination.offset, 0);
      assertEquals(body.pagination.limit, 20);
      assertEquals(body.pagination.total, 2);
      assertEquals(body.pagination.hasMore, false);
      assertEquals(globalThis.__lastUrl.includes("post_type=eq.pantry"), true);

      // 9. view=nearby -> get_nearby_posts RPC with the pantry filter and
      //    numeric coordinates; rows merged with the metadata projection.
      globalThis.__dbMode = "rows";
      globalThis.__tableCalls = 0;
      globalThis.__rpcBody = null;
      response = await handler(new Request(
        base + "/?view=nearby&lat=40.7128&lng=-74.0060&radiusMeters=5000",
        { method: "GET" },
      ));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);
      assertEquals(body.data.length, 1);
      assertEquals(body.data[0].post_name, "Nearby Pantry");
      assertEquals(body.data[0].distance_meters, 120);
      assertEquals(body.data[0].metadata, { ai_description_assisted: true });
      // RPC contract: pantry filter, numeric coordinates, handler default
      // page limit (21), null cursors when none supplied.
      assertEquals(globalThis.__rpcBody.post_type_filter, "pantry");
      assertEquals(globalThis.__rpcBody.user_lat, 40.7128);
      assertEquals(globalThis.__rpcBody.user_lng, -74.006);
      assertEquals(globalThis.__rpcBody.radius_meters, 5000);
      assertEquals(globalThis.__rpcBody.page_limit, 21);
      assertEquals(globalThis.__rpcBody.cursor_distance, null);
      assertEquals(globalThis.__rpcBody.cursor_id, null);
      assertEquals(globalThis.__tableCalls, 1); // metadata projection joined once

      // 10. Nearby with no rows -> empty success envelope; the metadata join
      //     is skipped entirely (early return).
      globalThis.__dbMode = "nearby-empty";
      globalThis.__tableCalls = 0;
      response = await handler(new Request(
        base + "/?view=nearby&lat=40.7128&lng=-74.0060&radiusMeters=5000",
        { method: "GET" },
      ));
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.success, true);
      assertEquals(body.data.length, 0);
      assertEquals(globalThis.__tableCalls, 0);

      // ---- Error paths. ----

      // 11. view=nearby without coordinates/radius -> 400 VALIDATION_ERROR
      //     (the nearby-read refine guard).
      response = await handler(new Request(base + "/?view=nearby", { method: "GET" }));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.success, false);
      assertEquals(body.error.code, "VALIDATION_ERROR");
      assertEquals(body.error.message.includes("Invalid query parameters"), true);

      // 12. Incomplete cursor (cursorDistance without cursorId) -> 400.
      response = await handler(new Request(
        base + "/?view=nearby&lat=40.7128&lng=-74.006&radiusMeters=5000&cursorDistance=10",
        { method: "GET" },
      ));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.error.code, "VALIDATION_ERROR");

      // 13. lat without lng -> 400 (coordinate-pair refine).
      response = await handler(new Request(base + "/?lat=40.7128", { method: "GET" }));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.error.code, "VALIDATION_ERROR");

      // 14. radiusMeters beyond the 805 km RPC keyset cap -> 400.
      response = await handler(new Request(
        base + "/?view=nearby&lat=40.7128&lng=-74.006&radiusMeters=900000",
        { method: "GET" },
      ));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.error.code, "VALIDATION_ERROR");

      // 15. Unknown view value -> 400 (enum).
      response = await handler(new Request(base + "/?view=bogus", { method: "GET" }));
      assertEquals(response.status, 400);
      body = await response.json();
      assertEquals(body.error.code, "VALIDATION_ERROR");

      // 16. Directory read failure -> unified 500 envelope. The thrown
      //     PostgREST error is a plain object; the factory catch wraps it in
      //     an Error, so the database code is lost and clients see
      //     INTERNAL_ERROR.
      globalThis.__dbMode = "error";
      response = await handler(new Request(base + "/?view=directory", { method: "GET" }));
      assertEquals(response.status, 500);
      body = await response.json();
      assertEquals(body.success, false);
      assertEquals(body.error.code, "INTERNAL_ERROR");
      globalThis.__dbMode = "rows";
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
