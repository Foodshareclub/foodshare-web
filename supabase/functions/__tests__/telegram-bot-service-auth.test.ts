/**
 * Route-level auth regression for POST /_internal/delete-messages.
 *
 * The route drains `group_message_deletions` with the service-role client:
 * it reads due rows and deletes Telegram messages with no user context.
 * Its only production caller is the `telegram-message-cleanup` pg_cron job,
 * which now authenticates with `Authorization: Bearer <cron_secret>` (see
 * migration 20261213000000). The route must therefore refuse anonymous and
 * forged-header callers before any queue read, and keep accepting the cron
 * credential.
 *
 * The entrypoint calls `Deno.serve` at module scope and exports no route
 * handlers, so — as in `vault-loader.test.ts` — the entrypoint is loaded in
 * a child process with `Deno.serve` stubbed, capturing the handler the real
 * `createAPIHandler` pipeline builds. Stubbing in-process would leak the
 * serve override into every other test that imports an entrypoint.
 */

import { assertEquals } from "@std/assert";

Deno.test(
  "telegram-bot delete-messages rejects anonymous and forged callers, accepts the cron bearer",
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
      Deno.env.set("CRON_SECRET", "test-cron-secret");
      Deno.env.set("TELEGRAM_BOT_TOKEN", "test-bot-token");
      Deno.env.delete("BOT_TOKEN");

      let handler;
      Deno.serve = (fn) => { handler = fn; };

      let queueReads = 0;
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/rest/v1/rpc/get_vault_secret") {
          // Vault absent everywhere: the function falls back to env.
          return Response.json(null);
        }
        if (url.pathname.endsWith("/auth/v1/user")) {
          // Definitive rejection: the factory downgrades to the anon
          // client and keeps the original request headers, so a Bearer
          // service credential still reaches the route's own gate.
          return Response.json(
            { code: "bad_jwt", msg: "stub" },
            { status: 401 },
          );
        }
        if (url.pathname.endsWith("/rest/v1/group_message_deletions")) {
          queueReads++;
          return Response.json([]);
        }
        throw new Error("unexpected fetch: " + url.toString());
      };

      await import(${JSON.stringify(entrypoint)});

      const base = "http://functions:9000/telegram-bot-foodshare";
      const post = (headers) => handler(new Request(
        base + "/_internal/delete-messages",
        { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" },
      ));

      // 1. Anonymous caller: the route is public at Kong (verify_jwt =
      // false for the webhook path), so the function-level gate is the
      // only thing between the internet and the deletion queue.
      let response = await post({});
      assertEquals(response.status, 403);
      let body = await response.text();
      assertEquals(body.includes("FORBIDDEN"), true);
      assertEquals(queueReads, 0);

      // 2. Forged x-supabase-cron: a header the caller writes is not a
      // credential. This is the exact header the old cron job sent.
      response = await post({ "x-supabase-cron": "true" });
      assertEquals(response.status, 403);
      body = await response.text();
      assertEquals(body.includes("FORBIDDEN"), true);
      assertEquals(queueReads, 0);

      // 3. The cron credential: the queue path must still run end to
      // end. The stub answers the due-row query with an empty queue,
      // so a 200 {"processed":0} plus one queue read proves auth
      // passed and the handler executed — not that it was refused.
      response = await post({ authorization: "Bearer test-cron-secret" });
      assertEquals(response.status, 200);
      body = await response.json();
      assertEquals(body.processed, 0);
      assertEquals(queueReads, 1);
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
    assertEquals(
      result.code,
      0,
      new TextDecoder().decode(result.stderr) +
        new TextDecoder().decode(result.stdout),
    );
  },
);
