import { assertEquals, assertStringIncludes } from "@std/assert";
import { createContext } from "../_shared/context.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { requireOpsAgent } from "../ops-v1/lib/auth.ts";
import {
  buildLogflareSql,
  normalizeLogRow,
  parseLogFilters,
  queryLogflare,
} from "../ops-v1/lib/logs.ts";
import { createOpsHandlers } from "../ops-v1/lib/handlers.ts";
import { latestByService, summarizeHealth } from "../ops-v1/lib/status.ts";
import { redactText } from "../ops-v1/lib/redact.ts";

const WINDOW = { defaultWindowMs: 15 * 60_000, maxWindowMs: 24 * 60 * 60_000 };

function handlerContext(request: Request): HandlerContext {
  return {
    request,
    ctx: createContext(request, "ops-v1"),
    userId: null,
    supabase: {} as HandlerContext["supabase"],
    body: undefined,
    query: {},
    params: {},
    headers: request.headers,
    idempotencyKey: null,
    corsHeaders: { "Access-Control-Allow-Origin": "*" },
    getSecret: async () => undefined,
  } as HandlerContext;
}

const status = {
  api: { enabled: true, read_only: true as const, version: "1" },
  revision: "a".repeat(40),
  health: "healthy" as const,
  services: [{ service: "api-v1-health", status: "healthy" }],
  active_incidents: [] as [],
  incidents_available: false as const,
  backup: { status: "unknown" as const, available: false as const },
  logs: { store: "logflare" as const, source: "deno-relay-logs" },
  evidence: { studio: "https://studio.test", grafana: "https://grafana.test" },
  generated_at: "2026-12-07T00:00:00.000Z",
};

Deno.test("ops auth requires the configured bearer token and fails closed", async () => {
  const none = await requireOpsAgent(new Request("http://ops.test/status"), async () => undefined);
  assertEquals(none, {
    ok: false,
    status: 503,
    code: "OPS_NOT_CONFIGURED",
    message: "The ops agent token is not configured",
  });
  const missing = await requireOpsAgent(
    new Request("http://ops.test/status"),
    async () => "secret",
  );
  assertEquals(missing.ok, false);
  if (!missing.ok) assertEquals(missing.status, 401);
  const wrong = await requireOpsAgent(
    new Request("http://ops.test/status", { headers: { authorization: "Bearer nope" } }),
    async () => "secret",
  );
  assertEquals(wrong.ok, false);
  const good = await requireOpsAgent(
    new Request("http://ops.test/status", { headers: { authorization: "Bearer secret" } }),
    async () => "secret",
  );
  assertEquals(good, { ok: true, scope: "ops:read" });
  const scoped = await requireOpsAgent(
    new Request("http://ops.test/status", {
      headers: { authorization: "Bearer secret#ops:read" },
    }),
    async () => "secret",
  );
  assertEquals(scoped, { ok: true, scope: "ops:read" });
  const wrongScope = await requireOpsAgent(
    new Request("http://ops.test/status", {
      headers: { authorization: "Bearer secret#ops:incident:write" },
    }),
    async () => "secret",
  );
  assertEquals(wrongScope.ok, false);
  if (!wrongScope.ok) assertEquals(wrongScope.status, 403);
});

Deno.test("log filters are bounded and reject invalid shapes", () => {
  const now = new Date("2026-12-07T12:00:00.000Z");
  const filters = parseLogFilters(new URLSearchParams(), WINDOW, now);
  assertEquals(filters.limit, 25);
  assertEquals(filters.until.toISOString(), now.toISOString());
  assertEquals(filters.since.toISOString(), "2026-12-07T11:45:00.000Z");

  for (
    const [key, value] of [
      ["severity", "trace"],
      ["request_id", "bad id"],
      ["trace_id", "abc"],
      ["limit", "101"],
      ["service", "../api"],
    ]
  ) {
    let threw = false;
    try {
      parseLogFilters(new URLSearchParams({ [key]: value }), WINDOW, now);
    } catch {
      threw = true;
    }
    assertEquals(threw, true, `${key}=${value} should fail`);
  }

  let threw = false;
  try {
    parseLogFilters(
      new URLSearchParams({
        since: "2026-12-06T00:00:00.000Z",
        until: "2026-12-07T12:00:00.000Z",
      }),
      WINDOW,
      now,
    );
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("Logflare SQL is fixed, bounded and never includes caller filters", () => {
  const sql = buildLogflareSql(
    "deno-relay-logs",
    new Date("2026-12-07T11:45:00.000Z"),
    new Date("2026-12-07T12:00:00.000Z"),
    500,
  );
  assertStringIncludes(sql, "SELECT id, timestamp, event_message, metadata FROM `deno-relay-logs`");
  assertStringIncludes(sql, "LIMIT 500");
  assertEquals(sql.includes(";"), false);
  assertEquals(sql.includes("request_id"), false);
});

Deno.test("Vector-style function logs normalize into the agent contract", () => {
  const row = {
    id: 42,
    timestamp: "2026-12-07T12:00:00.000Z",
    event_message: JSON.stringify({
      schema_version: "1.0",
      timestamp: "2026-12-07T12:00:00.000Z",
      severity: "error",
      event: "http.request.failed",
      service: "api-v1-health",
      service_version: "1.2.3",
      deployment_revision: "deadbeef",
      trace_id: "a".repeat(32),
      span_id: "b".repeat(16),
      request_id: "req_123",
      correlation_id: "corr-1",
      duration_ms: 12.5,
      http: { method: "GET", route: "/ready", status_code: 500 },
      message: "Authorization: Bearer super-secret-token",
      password: "hunter2",
    }),
    metadata: { project_ref: "foodshare", event: "http.request.failed" },
  };
  const event = normalizeLogRow(row);
  assertEquals(event.id, "42");
  assertEquals(event.severity, "error");
  assertEquals(event.event, "http.request.failed");
  assertEquals(event.service, "api-v1-health");
  assertEquals(event.request_id, "req_123");
  assertEquals(event.trace_id, "a".repeat(32));
  assertEquals(event.deployment_revision, "deadbeef");
  assertEquals(event.duration_ms, 12.5);
  assertEquals(event.http?.status_code, 500);
  assertStringIncludes(event.message, "Bearer [REDACTED]");
  assertEquals(event.message.includes("super-secret-token"), false);
  assertEquals("password" in event, false);
  const legacySeverity = normalizeLogRow({
    id: 43,
    timestamp: "2026-12-07T12:00:00.000Z",
    event_message: "legacy",
    metadata: { severity: "critical" },
  });
  assertEquals(legacySeverity.severity, "error");
  const tainted = normalizeLogRow({
    id: "password=hunter2",
    timestamp: "2026-12-07T12:00:00.000Z",
    event_message: "tainted",
    metadata: {
      service_version: "password=hunter2",
      deployment_revision: "Bearer abcdefghijklmnop",
    },
  });
  assertEquals(tainted.id, "password=[REDACTED]");
  assertEquals(tainted.service_version, "password=[REDACTED]");
  assertEquals(tainted.deployment_revision, "Bearer [REDACTED]");
});

Deno.test("redaction handles structured metadata and ANSI/control characters", () => {
  assertEquals(redactText("\u001b[31mpassword=hunter2\u001b[0m"), "password=[REDACTED]");
  assertEquals(
    redactText("https://x.test/?token=abc123&ok=1"),
    "https://x.test/?token=[REDACTED]&ok=1",
  );
  assertEquals(redactText("x access_token=abc123"), "x access_token=[REDACTED]");
  assertEquals(redactText("x client_secret=abc123"), "x client_secret=[REDACTED]");
  assertEquals(redactText("key sk-proj-abcdefghijklmnop"), "key [REDACTED]");
  assertEquals(redactText("nested password=hunter2"), "nested password=[REDACTED]");
});

Deno.test("queryLogflare sends the bearer in a header and filters by request id", async () => {
  let seenUrl = "";
  let seenToken = "";
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seenUrl = String(input);
    seenToken = new Headers(init?.headers).get("x-api-key") ?? "";
    return Response.json([
      {
        id: 1,
        timestamp: "2026-12-07T12:00:00.000Z",
        event_message: JSON.stringify({ request_id: "req_1", message: "ok" }),
        metadata: { service: "api-v1-health" },
      },
      {
        id: 2,
        timestamp: "2026-12-07T12:00:01.000Z",
        event_message: JSON.stringify({ request_id: "req_2", message: "other" }),
      },
    ]);
  }) as typeof fetch;
  const result = await queryLogflare(
    {
      request_id: "req_1",
      since: new Date("2026-12-07T11:45:00.000Z"),
      until: new Date("2026-12-07T12:00:00.000Z"),
      limit: 25,
    },
    {
      url: "http://analytics:4000",
      token: "private-token",
      source: "deno-relay-logs",
      fetchLimit: 500,
      timeoutMs: 1_000,
      fetchImpl: fakeFetch,
    },
  );
  assertEquals(seenToken, "private-token");
  assertEquals(seenUrl.includes("private-token"), false);
  assertEquals(result.events.length, 1);
  assertEquals(result.events[0].request_id, "req_1");
  assertEquals(result.scanned, 2);
});

Deno.test("a targeted request lookup walks older pages instead of reporting a false negative", async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls++;
    if (calls === 1) {
      return Response.json([
        { id: 1, timestamp: "2026-12-07T12:00:01.000Z", event_message: "newer" },
        { id: 2, timestamp: "2026-12-07T12:00:00.000Z", event_message: "newest page" },
      ]);
    }
    return Response.json([
      {
        id: 3,
        timestamp: "2026-12-07T11:59:00.000Z",
        event_message: JSON.stringify({ request_id: "req_target", message: "found" }),
      },
    ]);
  }) as typeof fetch;
  const result = await queryLogflare(
    {
      request_id: "req_target",
      since: new Date("2026-12-07T11:45:00.000Z"),
      until: new Date("2026-12-07T12:00:02.000Z"),
      limit: 25,
    },
    {
      url: "http://analytics:4000",
      token: "private-token",
      source: "deno-relay-logs",
      fetchLimit: 2,
      timeoutMs: 1_000,
      fetchImpl: fakeFetch,
    },
  );
  assertEquals(calls, 2);
  assertEquals(result.events.length, 1);
  assertEquals(result.events[0].request_id, "req_target");
  assertEquals(result.scanned, 3);
});

Deno.test("same-millisecond pagination reports truncation instead of a silent miss", async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls++;
    return Response.json([
      { id: 1, timestamp: "2026-12-07T12:00:00.000Z", event_message: "same ms" },
      { id: 2, timestamp: "2026-12-07T12:00:00.000Z", event_message: "same ms" },
    ]);
  }) as typeof fetch;
  const result = await queryLogflare(
    {
      request_id: "req_missing",
      since: new Date("2026-12-07T11:45:00.000Z"),
      until: new Date("2026-12-07T12:00:01.000Z"),
      limit: 25,
    },
    {
      url: "http://analytics:4000",
      token: "private-token",
      source: "deno-relay-logs",
      fetchLimit: 2,
      timeoutMs: 1_000,
      fetchImpl: fakeFetch,
    },
  );
  assertEquals(calls, 2);
  assertEquals(result.events.length, 0);
  assertEquals(result.truncated, true);
});

Deno.test("ops handlers are disabled by default, then expose the bounded read surface", async () => {
  let queried: unknown;
  const base = {
    queryLogs: async (filters: unknown) => {
      queried = filters;
      return {
        events: [],
        scanned: 0,
        truncated: false,
        source: "deno-relay-logs",
        window: { since: "2026-12-07T11:45:00.000Z", until: "2026-12-07T12:00:00.000Z" },
      };
    },
    getStatus: async () => status,
    getRequestStatus: async () => status,
    authenticate: async () => ({ ok: true as const, scope: "ops:read" as const }),
    now: () => new Date("2026-12-07T12:00:00.000Z"),
  };
  const disabled = createOpsHandlers({
    ...base,
    config: { ...WINDOW, enabled: false } as never,
  });
  const health = await disabled.handleGet(
    handlerContext(new Request("http://ops.test/ops-v1/health")),
  );
  assertEquals(health.status, 200);
  assertEquals((await health.json()).enabled, false);
  const off = await disabled.handleGet(
    handlerContext(new Request("http://ops.test/ops-v1/status")),
  );
  assertEquals(off.status, 503);

  const enabled = createOpsHandlers({
    ...base,
    config: {
      ...WINDOW,
      enabled: true,
      fetchLimit: 500,
      logflareTimeoutMs: 1_000,
      logflareUrl: "http://analytics:4000",
      logflareSource: "deno-relay-logs",
      evidence: { studio: "https://studio.test", grafana: "https://grafana.test" },
    },
  });
  const statusResponse = await enabled.handleGet(
    handlerContext(new Request("http://ops.test/ops-v1/status")),
  );
  assertEquals(statusResponse.status, 200);
  assertEquals(statusResponse.headers.get("Cache-Control"), "private, no-store");
  const body = await statusResponse.json();
  assertEquals(body.data.health, "healthy");
  assertEquals(body.data.incidents_available, false);

  const logs = await enabled.handleGet(
    handlerContext(new Request("http://ops.test/ops-v1/logs?request_id=req_1&limit=5")),
  );
  assertEquals(logs.status, 200);
  assertEquals((queried as { request_id: string; limit: number }).request_id, "req_1");
  assertEquals((queried as { limit: number }).limit, 5);

  const request = await enabled.handleGet(
    handlerContext(new Request("http://ops.test/ops-v1/requests/req_1")),
  );
  assertEquals(request.status, 200);
  const requestBody = await request.json();
  assertEquals(requestBody.data.request_id, "req_1");
  assertEquals(requestBody.data.incident, null);
  assertEquals(requestBody.data.incidents_available, false);
});

Deno.test("status uses the latest health row per service and never invents incidents", async () => {
  const rows = [
    { service: "b", status: "failed", created_at: "2026-12-07T12:00:00.000Z" },
    { service: "a", status: "healthy", created_at: "2026-12-07T12:00:00.000Z" },
    { service: "a", status: "failed", created_at: "2026-12-07T11:00:00.000Z" },
  ];
  const latest = latestByService(rows, Date.parse("2026-12-07T12:05:00.000Z"));
  assertEquals(latest.map((row) => row.service), ["a", "b"]);
  assertEquals(latest[0].status, "healthy");
  assertEquals(summarizeHealth(latest), "degraded");
  assertEquals(summarizeHealth([{ service: "a", status: "unhealthy" }]), "unhealthy");
  const stale = latestByService(
    [{ service: "a", status: "healthy", created_at: "2026-12-07T11:00:00.000Z" }],
    Date.parse("2026-12-07T12:30:00.000Z"),
  );
  assertEquals(stale[0].status, "stale");
  assertEquals(stale[0].stale, true);
  assertEquals(summarizeHealth(stale), "degraded");
  assertEquals(summarizeHealth([]), "unknown");
});
