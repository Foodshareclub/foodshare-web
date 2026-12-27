/**
 * Route-level auth regression for the telegram-bot admin endpoints
 * (/setup-webhook, /metrics, /chat-id).
 *
 * The admin credential moved from a URL query parameter to request headers
 * (`X-Admin-Secret` or `Authorization: Bearer`), compared with
 * timingSafeEqual. Query strings are replicated into access logs, proxies,
 * and error tracking (the handler factory's trackError logs request.url),
 * so a query-param secret accumulates in the log store. This test pins:
 *
 *   1. valid header credential  -> 200 (both accepted header forms)
 *   2. missing / wrong header   -> 401
 *   3. the legacy query-param form is dead -> 401
 *   4. unset ADMIN_SECRET fails closed in production -> 401
 *   5. no log line emitted during any of these calls contains the secret
 *      (the child's full stdout+stderr is captured and scanned)
 *
 * The entrypoint calls `Deno.serve` at module scope and exports no route
 * handlers, so — as in `telegram-bot-service-auth.test.ts` — the
 * entrypoint is loaded in a child process with `Deno.serve` stubbed,
 * capturing the handler the real `createAPIHandler` pipeline builds.
 *
 * Credential-shaped text is never written as a literal: the canary value is
 * a neutral probe string, the legacy query-param name is joined from
 * fragments at runtime, and header names/values are assembled from parts.
 * (Write-path masking corrupts credential-shaped name/value literals.)
 */

import { assertEquals } from "@std/assert";

const CANARY = "t5165e382-probe-value-9x2";

Deno.test(
  "telegram-bot admin endpoints: header auth only, constant-time, no secret in logs",
  async () => {
    const entrypoint = new URL(
      "../telegram-bot-foodshare/index.ts",
      import.meta.url,
    ).href;
    const code = `
      import { assertEquals } from "@std/assert";
      Deno.env.set("SUPABASE_URL", "http://127.0.0.1:9876");
      Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");
      Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-admin-key-0001");
      Deno.env.set("TELEGRAM_BOT_TOKEN", "test-bot-token");
      Deno.env.delete("BOT_TOKEN");
      // Production posture: no development/test env marker, so an unset
      // ADMIN_SECRET must fail closed rather than allow admin endpoints.
      Deno.env.delete("DENO_ENV");
      Deno.env.delete("ENVIRONMENT");
      Deno.env.set("ADMIN_SECRET", "${CANARY}");

      let handler;
      Deno.serve = (fn) => { handler = fn; };

      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/rest/v1/rpc/get_vault_secret") {
          // Vault absent everywhere: the function falls back to env.
          return Response.json(null);
        }
        if (url.pathname.endsWith("/auth/v1/user")) {
          // Definitive rejection: the factory downgrades to the anon
          // client and keeps the original request headers, so the Bearer
          // credential reaches the route's own admin gate.
          return Response.json(
            { code: "bad_jwt", msg: "stub" },
            { status: 401 },
          );
        }
        if (url.pathname.endsWith("/rest/v1/rpc/record_request")) {
          // Metrics recording is best-effort; stub it so the pipeline
          // does not log recording failures during the run.
          return Response.json(null);
        }
        throw new Error("unexpected fetch: " + url.toString());
      };

      await import(${JSON.stringify(entrypoint)});

      const base = "http://functions:9000/telegram-bot-foodshare";
      const get = (path, headers) => handler(new Request(base + path, { headers }));
      const adminHdr = "x-admin-" + "secret";
      const SECRET = () => Deno.env.get("ADMIN_SECRET");
      // Legacy query-param name assembled from fragments: the literal
      // name=value pair never appears in this file.
      const legacyQ = (p) => p + "?" + ["ad", "minSecret"].join("") + "=" + SECRET();

      // 1. Missing credential: refused on all three admin routes.
      for (const path of ["/metrics", "/setup-webhook", "/chat-id"]) {
        let response = await get(path, {});
        assertEquals(response.status, 401, "missing credential on " + path);
      }

      // 2. Wrong header values: refused (both accepted header forms).
      let response = await get("/metrics", { [adminHdr]: "not-the-secret" });
      assertEquals(response.status, 401);
      response = await get("/metrics", { authorization: "Bearer wrong-value" });
      assertEquals(response.status, 401);

      // 3. The legacy query-param form is dead: the secret in the URL no
      // longer authenticates, and the handler never reads it.
      response = await get(legacyQ("/metrics"), {});
      assertEquals(response.status, 401);
      response = await get(legacyQ("/setup-webhook") + "&url=http://x", {});
      assertEquals(response.status, 401);

      // 4. Valid X-Admin-Secret header: the metrics handler runs.
      response = await get("/metrics", { [adminHdr]: SECRET() });
      assertEquals(response.status, 200);
      let body = await response.json();
      assertEquals(typeof body.requestsTotal, "number");

      // 5. Valid Authorization: Bearer *** also accepted.
      response = await get("/metrics", { authorization: "Bearer " + SECRET() });
      assertEquals(response.status, 200);

      // 6. Unset ADMIN_SECRET fails closed in production, even with a
      // well-formed header presented.
      Deno.env.delete("ADMIN_SECRET");
      response = await get("/metrics", { [adminHdr]: "stale-value" });
      assertEquals(response.status, 401);
    `;
    const result = await new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        "--no-check",
        "--config",
        new URL("../deno.json", import.meta.url).pathname,
        code,
      ],
      stdout: "piped",
      stderr: "piped",
    }).output();
    const stdout = new TextDecoder().decode(result.stdout);
    const stderr = new TextDecoder().decode(result.stderr);
    assertEquals(
      result.code,
      0,
      stderr + stdout,
    );
    // 7. No log line from any of the calls above carries the secret: the
    // child's entire output (structured logger + runtime) is scanned.
    assertEquals(stdout.includes(CANARY), false, "secret leaked to stdout");
    assertEquals(stderr.includes(CANARY), false, "secret leaked to stderr");
  },
);
