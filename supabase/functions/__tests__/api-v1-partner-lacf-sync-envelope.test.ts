/**
 * Envelope contract test for the `api-v1-partner-lacf-sync` edge function.
 *
 * The function is SERVICE-GATED (`requireServiceAuth` in the handler; factory
 * `requireAuth: false`), GET-only, and defaults to a dry run. Its auth surface
 * is the inverse of a public read: anonymous and forged callers must be refused
 * (403) before any Airtable read, and a valid service credential must reach the
 * handler. `api-v1-partner-lacf-sync/index.ts` calls `Deno.serve` at module
 * scope and exports no route handlers, so — as in `telegram-bot-service-auth.test.ts`
 * and `vault-loader.test.ts` — the entrypoint is loaded in a child process with
 * `Deno.serve` stubbed, capturing the handler the real `createAPIHandler`
 * pipeline builds. Stubbing in-process would leak the serve override into every
 * other test that imports an entrypoint.
 *
 * Scenarios: anonymous + forged-cron + wrong-bearer refusal (403, no Airtable
 * read — the gate is the only thing between the internet and a partner-base
 * read); the valid cron bearer and the X-Cron-Secret header form each reaching
 * the handler (Airtable stubbed to an empty source → 409 refused_empty_source,
 * proving auth passed and the run executed rather than being refused at the
 * gate); and the GET-only 405.
 */

import { assertEquals } from "@std/assert";

Deno.test(
  "api-v1-partner-lacf-sync: service-auth stance, envelope and error paths",
  async () => {
    const entrypoint = new URL(
      "../api-v1-partner-lacf-sync/index.ts",
      import.meta.url,
    ).href;
    const code = `
      import { assertEquals } from "@std/assert";
      Deno.env.set("SUPABASE_URL", "http://127.0.0.1:9876");
      Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");
      Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-admin-key-0001");
      Deno.env.set("CRON_SECRET", "test-cron-secret");
      Deno.env.set("AIRTABLE_API_TOKEN", "test-airtable-token");
      Deno.env.set("AIRTABLE_LACF_BASE_ID", "appTESTBASE");
      Deno.env.set("AIRTABLE_LACF_TABLE_ID", "tblTESTTABLE");
      Deno.env.delete("INTERNAL_SERVICE_SECRET");

      let handler;
      Deno.serve = (fn) => { handler = fn; };

      let airtableReads = 0;
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/rest/v1/rpc/get_vault_secret") {
          // Vault absent everywhere: the function falls back to env.
          return Response.json(null);
        }
        if (url.pathname === "/rest/v1/rpc/record_request") {
          // createAPIHandler's request recorder; non-blocking, accept it.
          return Response.json(null, { status: 201 });
        }
        if (url.pathname === "/auth/v1/user") {
          // Bearer-bearing requests identify the caller here before the
          // handler's own service gate runs; requireAuth is false, so this is
          // a pipeline formality — the real gate is requireServiceAuth.
          return Response.json({ role: "service_role" });
        }
        if (
          url.hostname === "api.airtable.com" &&
          url.pathname.startsWith("/v0/appTESTBASE/tblTESTTABLE")
        ) {
          airtableReads++;
          // Empty source: the handler must refuse the run (409) rather than
          // write nothing silently.
          return Response.json({ records: [], offset: null });
        }
        throw new Error("unexpected fetch: " + url.toString());
      };

      await import(${JSON.stringify(entrypoint)});

      const base = "http://functions:9000/api-v1-partner-lacf-sync";
      const get = (path, hdrs) =>
        handler(new Request(base + path, { headers: hdrs }));

      // 1. Anonymous caller: the service gate is the only thing between the
      //    internet and a partner-base read; refuse before any Airtable call.
      let response = await get("/");
      assertEquals(response.status, 403);
      assertEquals(airtableReads, 0);

      // 2. Forged x-supabase-cron: a header the caller writes is not a
      //    credential (the old implementation trusted it; it is gone).
      response = await get("/", { "x-supabase-cron": "true" });
      assertEquals(response.status, 403);
      assertEquals(airtableReads, 0);

      // 3. A wrong bearer is refused too, before any Airtable call.
      response = await get("/", { authorization: "Bearer not-the-secret" });
      assertEquals(response.status, 403);
      assertEquals(airtableReads, 0);

      // 4. The cron credential reaches the handler: Airtable stubbed to an
      //    empty source yields 409 refused_empty_source — proof auth passed and
      //    the run executed, not a refusal at the gate.
      response = await get("/", { authorization: "Bearer test-cron-secret" });
      assertEquals(response.status, 409);
      let body = await response.json();
      assertEquals(body.outcome, "refused_empty_source");
      assertEquals(body.network, "lacf");
      assertEquals(airtableReads >= 1, true);

      // 5. The X-Cron-Secret header form is an equally valid credential.
      airtableReads = 0;
      response = await get("/", { "x-cron-secret": "test-cron-secret" });
      assertEquals(response.status, 409);
      assertEquals(airtableReads >= 1, true);

      // 6. GET-only: a POST is not an allowed method.
      response = await handler(
        new Request(base + "/", {
          method: "POST",
          headers: { authorization: "Bearer test-cron-secret" },
          body: "{}",
        }),
      );
      assertEquals(response.status, 405);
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
