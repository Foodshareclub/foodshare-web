import { assertEquals, assertStringIncludes } from "@std/assert";
import { clearContext, createContext, setUserId } from "../_shared/context.ts";
import { info, LOG_SCHEMA_VERSION } from "../_shared/logger.ts";

Deno.test("the log envelope carries schema, trace and request fields", () => {
  const traceId = "a".repeat(32);
  const spanId = "b".repeat(16);
  createContext(
    new Request("http://ops.test/ready", {
      headers: { traceparent: `00-${traceId}-${spanId}-01`, "x-request-id": "client-req" },
    }),
    "ops-v1",
  );
  setUserId("00000000-0000-0000-0000-000000000001");
  const lines: string[] = [];
  const original = console.log;
  console.log = (value: unknown) => lines.push(String(value));
  try {
    info("probe", { event: "ops.probe", duration_ms: 3 });
    info("password=hunter2", { event: "ops.secret" });
    info("client_secret=abc123", {
      event: "ops.legacy",
      severity: "critical",
      level: "debug",
      requestId: "req_123456789012345678901",
      url: "https://x.test/?token=abc123",
    });
    info("details", {
      event: "ops.details",
      error: { name: "E", message: "m", details: "stack\n  at line" },
    });
  } finally {
    console.log = original;
  }
  const entry = JSON.parse(lines[0]);
  assertEquals(entry.schema_version, LOG_SCHEMA_VERSION);
  assertEquals(entry.severity, "info");
  assertEquals(entry.event, "ops.probe");
  assertEquals(entry.trace_id, traceId);
  assertEquals(entry.span_id.length, 16);
  assertEquals(entry.span_id === spanId, false);
  assertEquals(entry.correlation_id, "client-req");
  assertEquals(typeof entry.request_id, "string");
  assertEquals(typeof entry.duration_ms, "number");
  assertEquals(entry.service, "ops-v1");
  assertEquals(entry.actor, "user");
  assertEquals(/^u_[0-9a-f]{16}$/.test(entry.user_id_hash), true);
  assertEquals("userId" in entry, false);
  const secretEntry = JSON.parse(lines[1]);
  assertEquals(secretEntry.message, "password=[REDACTED]");
  const legacy = JSON.parse(lines[2]);
  assertEquals(legacy.severity, "info");
  assertEquals(legacy.level, "info");
  assertEquals(legacy.message, "client_secret=[REDACTED]");
  assertEquals(legacy.requestId, entry.requestId);
  assertEquals(legacy.requestId.includes("REDACTED"), false);
  assertEquals(legacy.url, "https://x.test/?token=[REDACTED]");
  const details = JSON.parse(lines[3]);
  assertEquals(details.error.details, undefined);
});

Deno.test("data-supplied userIds are hashed distinctly, never as a placeholder", () => {
  clearContext();
  const lines: string[] = [];
  const original = console.log;
  console.log = (value: unknown) => lines.push(String(value));
  try {
    info("one", { userId: "00000000-0000-0000-0000-000000000001" });
    info("two", { userId: "00000000-0000-0000-0000-000000000002" });
  } finally {
    console.log = original;
  }
  const one = JSON.parse(lines[0]);
  const two = JSON.parse(lines[1]);
  assertEquals(/^u_[0-9a-f]{16}$/.test(one.user_id_hash), true);
  assertEquals(one.user_id_hash === two.user_id_hash, false);
  assertEquals("userId" in one, false);
  assertEquals(one.actor, "user");
});

Deno.test("Vector parses function JSON and indexes request/trace metadata", async () => {
  const path = new URL("../../../volumes/logs/vector.yml", import.meta.url);
  const source = await Deno.readTextFile(path);
  assertStringIncludes(source, "parsed, err = parse_json(.event_message)");
  assertStringIncludes(source, ".metadata = merge!(.metadata, parsed)");
});

Deno.test("the functions container name matches the Vector route and reaches Logflare", async () => {
  const compose = await Deno.readTextFile(new URL("../../../compose.yaml", import.meta.url));
  const vector = await Deno.readTextFile(
    new URL("../../../volumes/logs/vector.yml", import.meta.url),
  );
  assertStringIncludes(compose, "container_name: supabase-edge-functions");
  assertStringIncludes(vector, '.appname == "supabase-edge-functions"');
});

Deno.test("the alerts migration restores the ack shape the baseline functions use", async () => {
  const path = new URL(
    "../../migrations/20261207010000_metrics_alerts_ack_columns.sql",
    import.meta.url,
  );
  const source = await Deno.readTextFile(path);
  assertStringIncludes(
    source,
    "ADD COLUMN IF NOT EXISTS acknowledged boolean NOT NULL DEFAULT false",
  );
  assertStringIncludes(source, "ADD COLUMN IF NOT EXISTS acknowledged_by uuid");
  assertStringIncludes(source, "ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz");
  assertStringIncludes(source, "idx_metrics_alerts_acknowledged_created");
});

Deno.test("the metrics migration grants service_role the schema, tables and sequences it needs", async () => {
  const source = await Deno.readTextFile(
    new URL("../../migrations/20261207020000_metrics_service_role_grants.sql", import.meta.url),
  );
  assertStringIncludes(source, "GRANT USAGE ON SCHEMA metrics TO service_role");
  assertStringIncludes(
    source,
    "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA metrics TO service_role",
  );
  assertStringIncludes(
    source,
    "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA metrics TO service_role",
  );
});
