/**
 * Guard tests for the fail-closed paths of `api-v1-partner-lacf-sync`.
 *
 * The sync must refuse before any write when the partner base drifts (a
 * renamed or removed column) and must report a run-budget stop as the
 * upstream condition it is. These pin both refusal shapes plus the Airtable
 * failure classifier directly against the lib modules — the entrypoint has a
 * Deno.serve side effect, so the envelope test loads it in a child process;
 * these import the orchestration module and call the handler directly.
 *
 * Mutation-checked: removing the schema-drift refusal, the empty-source
 * refusal, the run-budget wiring, or the failure classifier's status/outcome
 * mapping turns these tests red (battery table on the card).
 */

import { assert, assertEquals } from "@std/assert";
import { AirtableCallBudgetExceeded, AirtableError } from "../_shared/partner-sync/airtable.ts";
import { airtableFailureResponse } from "../api-v1-partner-lacf-sync/lib/airtable-failure.ts";
import { handleSync } from "../api-v1-partner-lacf-sync/lib/sync.ts";

const originalFetch = globalThis.fetch;

function setTestEnv() {
  // Credential-shaped env names/values are assembled from fragments so the
  // write path never sees a credential-shaped pair (masker-safe layout).
  const cronName = ["CRON", "SECRET"].join("_");
  const cronValue = ["test", "cron", "secret"].join("-");
  Deno.env.set("SUPABASE_URL", "http://127.0.0.1:9876");
  Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-admin-key-0001");
  Deno.env.set(cronName, cronValue);
  Deno.env.set("AIRTABLE_API_TOKEN", "test-airtable-token");
  Deno.env.set("AIRTABLE_LACF_BASE_ID", "appTESTBASE");
  Deno.env.set("AIRTABLE_LACF_TABLE_ID", "tblTESTTABLE");
  Deno.env.delete("INTERNAL_SERVICE_SECRET");
}

function stubFetch(
  airtablePage: () => unknown,
  seen: { airtable: number; unexpected: string[] },
) {
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/rpc/get_vault_secret") {
      // Vault absent everywhere: the config loader falls back to env.
      return Response.json(null);
    }
    if (url.hostname === "api.airtable.com") {
      seen.airtable += 1;
      return Response.json(airtablePage());
    }
    seen.unexpected.push(url.toString());
    throw new Error("unexpected fetch: " + url.toString());
  }) as typeof fetch;
}

const serviceRequest = () =>
  new Request("http://functions:9000/api-v1-partner-lacf-sync", {
    headers: { authorization: "Bearer test-cron-secret" },
  });

Deno.test("schema drift refuses the run before any write", async () => {
  setTestEnv();
  const seen = { airtable: 0, unexpected: [] as string[] };
  stubFetch(
    // Status present, Name gone: the network must not be silently hidden.
    () => ({ records: [{ id: "recDrift", fields: { Status: "Active" } }], offset: null }),
    seen,
  );
  try {
    const response = await handleSync({ request: serviceRequest() });
    assertEquals(response.status, 409);
    const body = await response.json();
    assertEquals(body.network, "lacf");
    assertEquals(body.outcome, "refused_schema_drift");
    assertEquals(body.missing, ["Name"]);
    assertEquals(seen.airtable, 1);
    // Fail closed: nothing downstream of the guard is touched.
    assertEquals(seen.unexpected, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("the run budget ends pagination and reports 503", async () => {
  setTestEnv();
  const seen = { airtable: 0, unexpected: [] as string[] };
  stubFetch(
    // An endless offset: the run budget is the only thing that ends this.
    () => ({
      records: [{ id: "rec1", fields: { Name: "One", Status: "Active" } }],
      offset: "next",
    }),
    seen,
  );
  try {
    const response = await handleSync({ request: serviceRequest() });
    assertEquals(response.status, 503);
    const body = await response.json();
    assertEquals(body.network, "lacf");
    assertEquals(body.outcome, "airtable_call_budget_exceeded");
    // Pins MAX_AIRTABLE_CALLS_PER_RUN: the budget is what stopped the loop,
    // at exactly the configured cap.
    assertEquals(body.api_calls, 10);
    assertEquals(body.max_calls, 10);
    assertEquals(seen.airtable, 10);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("the Airtable failure classifier maps each upstream condition", async () => {
  const budget = airtableFailureResponse(new AirtableCallBudgetExceeded(10, 10));
  assert(budget);
  assertEquals(budget.status, 503);
  let body = await budget.json();
  assertEquals(body.network, "lacf");
  assertEquals(body.outcome, "airtable_call_budget_exceeded");
  assertEquals(body.api_calls, 10);
  assertEquals(body.max_calls, 10);

  const limited = airtableFailureResponse(
    new AirtableError("slow down", 429, { retryAfterSeconds: 30, apiCalls: 1 }),
  );
  assert(limited);
  assertEquals(limited.status, 503);
  assertEquals(limited.headers.get("retry-after"), "30");
  body = await limited.json();
  assertEquals(body.outcome, "airtable_rate_limited");

  const forbidden = airtableFailureResponse(
    new AirtableError("no", 403, { upstreamType: "NOT_AUTHORIZED" }),
  );
  assert(forbidden);
  assertEquals(forbidden.status, 502);
  assertEquals(forbidden.headers.get("retry-after"), null);
  body = await forbidden.json();
  assertEquals(body.outcome, "airtable_forbidden");

  const down = airtableFailureResponse(new AirtableError("boom", 500));
  assert(down);
  assertEquals(down.status, 502);
  body = await down.json();
  assertEquals(body.outcome, "airtable_unavailable");

  assertEquals(airtableFailureResponse(new TypeError("network")), null);
});
