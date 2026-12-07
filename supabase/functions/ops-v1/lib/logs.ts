/**
 * Read-only log access over the existing Logflare store.
 *
 * The caller never supplies SQL. The query is a fixed SELECT over the
 * configured source; only validated, server-generated ISO timestamps are
 * interpolated. Service/event/severity/request filters are applied after the
 * bounded fetch, so filter values cannot reach the query text either.
 */
import { OpsError } from "./errors.ts";
import { redactText, selectError, selectHttp } from "./redact.ts";
import type { OpsConfig } from "./config.ts";

export type LogSeverity = "debug" | "info" | "warn" | "error" | "fatal";

export interface LogFilters {
  service?: string;
  severity?: LogSeverity;
  event?: string;
  request_id?: string;
  trace_id?: string;
  since: Date;
  until: Date;
  limit: number;
}

export interface NormalizedLogEvent {
  id: string;
  timestamp: string;
  severity: LogSeverity;
  event: string;
  service: string;
  service_version?: string;
  deployment_revision?: string;
  trace_id?: string;
  span_id?: string;
  request_id?: string;
  correlation_id?: string;
  duration_ms?: number;
  message: string;
  http?: Record<string, unknown>;
  error?: { name?: string; message?: string; code?: string };
}

export interface LogQueryResult {
  events: NormalizedLogEvent[];
  scanned: number;
  truncated: boolean;
  source: string;
  window: { since: string; until: string };
}

export interface LogflareConfig {
  url: string;
  token: string;
  source: string;
  fetchLimit: number;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

const SEVERITIES = new Set<LogSeverity>(["debug", "info", "warn", "error", "fatal"]);
const SERVICE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const EVENT = /^[a-z0-9][a-z0-9._-]{0,95}$/i;
export const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const TRACE_ID = /^[0-9a-f]{32}$/i;
const SOURCE = /^[A-Za-z0-9_.-]{1,80}$/;
const MAX_MESSAGE = 2_000;

function inputError(code: string, message: string): OpsError {
  return new OpsError(code, 400, message);
}

function integer(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) throw inputError("INVALID_LIMIT", "limit must be a positive integer");
  const value = Number.parseInt(raw, 10);
  if (value < min || value > max) {
    throw inputError("INVALID_LIMIT", `limit must be between ${min} and ${max}`);
  }
  return value;
}

function timestamp(raw: string | null, name: string): Date | undefined {
  if (raw === null || raw === "") return undefined;
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) {
    throw inputError(`INVALID_${name.toUpperCase()}`, `${name} must be an ISO timestamp`);
  }
  return value;
}

/** Parse and bound the agent-facing query parameters. */
export function parseLogFilters(
  params: URLSearchParams,
  config: Pick<OpsConfig, "defaultWindowMs" | "maxWindowMs">,
  now: Date = new Date(),
): LogFilters {
  const until = timestamp(params.get("until"), "until") ?? now;
  const since = timestamp(params.get("since"), "since") ??
    new Date(until.getTime() - config.defaultWindowMs);
  if (since.getTime() >= until.getTime()) {
    throw inputError("INVALID_WINDOW", "since must be before until");
  }
  if (until.getTime() - since.getTime() > config.maxWindowMs) {
    throw inputError("WINDOW_TOO_LARGE", "the requested window exceeds the maximum");
  }

  const service = params.get("service")?.trim() || undefined;
  if (service && !SERVICE.test(service)) {
    throw inputError("INVALID_SERVICE", "service has an invalid shape");
  }
  const event = params.get("event")?.trim() || undefined;
  if (event && !EVENT.test(event)) throw inputError("INVALID_EVENT", "event has an invalid shape");
  const severityRaw = params.get("severity")?.trim().toLowerCase() || undefined;
  if (severityRaw && !SEVERITIES.has(severityRaw as LogSeverity)) {
    throw inputError("INVALID_SEVERITY", "severity must be debug, info, warn, error or fatal");
  }
  const requestId = params.get("request_id")?.trim() || undefined;
  if (requestId && !REQUEST_ID_RE.test(requestId)) {
    throw inputError("INVALID_REQUEST_ID", "request_id has an invalid shape");
  }
  const traceId = params.get("trace_id")?.trim() || undefined;
  if (traceId && !TRACE_ID.test(traceId)) {
    throw inputError("INVALID_TRACE_ID", "trace_id must be 32 hex characters");
  }

  return {
    service,
    severity: severityRaw as LogSeverity | undefined,
    event,
    request_id: requestId,
    trace_id: traceId,
    since,
    until,
    limit: integer(params.get("limit"), 25, 1, 100),
  };
}

/** A fixed query. The only interpolated values are server-generated dates. */
export function buildLogflareSql(
  source: string,
  since: Date,
  until: Date,
  fetchLimit: number,
): string {
  const table = SOURCE.test(source) ? source : "deno-relay-logs";
  const limit = Math.min(1_000, Math.max(1, Math.trunc(fetchLimit)));
  return `SELECT id, timestamp, event_message, metadata FROM \`${table}\` WHERE timestamp >= '${since.toISOString()}' AND timestamp <= '${until.toISOString()}' ORDER BY CAST(timestamp AS TIMESTAMP) DESC LIMIT ${limit}`;
}

function parseJsonObject(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string") return undefined;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

function metadataObject(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    return value.reduce<Record<string, unknown>>((out, item) => {
      const object = parseJsonObject(item);
      return object ? { ...out, ...object } : out;
    }, {});
  }
  return parseJsonObject(value) ?? {};
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeSeverity(value: unknown): LogSeverity {
  const raw = typeof value === "string" ? value.toLowerCase() : "info";
  if (SEVERITIES.has(raw as LogSeverity)) return raw as LogSeverity;
  // Older application events used ErrorSeverity labels. Map them instead of
  // silently turning every high/critical event into an info event.
  switch (raw) {
    case "trace":
    case "debug":
      return "debug";
    case "low":
      return "info";
    case "medium":
    case "warning":
      return "warn";
    case "high":
    case "critical":
    case "panic":
      return "error";
    default:
      return "info";
  }
}

function normalizeTimestamp(value: unknown): string {
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function normalizeName(value: unknown, fallback: string, pattern: RegExp): string {
  const raw = stringField(value) ?? fallback;
  return pattern.test(raw) ? raw.toLowerCase() : fallback;
}

/** Normalize one Logflare row, treating both message and metadata as untrusted. */
export function normalizeLogRow(row: Record<string, unknown>, index = 0): NormalizedLogEvent {
  const parsedMessage = parseJsonObject(row.event_message);
  const metadata = metadataObject(row.metadata);
  const parsed = parsedMessage ?? {};
  const merged = { ...metadata, ...parsed };
  const rawMessage = stringField(row.event_message) ?? stringField(merged.message) ?? "log event";
  const message = redactText(
    parsedMessage ? stringField(merged.message) ?? "log event" : rawMessage,
    MAX_MESSAGE,
  );
  const timestamp = normalizeTimestamp(row.timestamp ?? merged.timestamp);
  const rawRequestId = stringField(merged.request_id) ?? stringField(merged.requestId);
  const requestId = rawRequestId && REQUEST_ID_RE.test(rawRequestId) ? rawRequestId : undefined;
  const rawTraceId = stringField(merged.trace_id) ?? stringField(merged.traceId);
  const traceId = rawTraceId && TRACE_ID.test(rawTraceId) ? rawTraceId.toLowerCase() : undefined;
  const rawSpanId = stringField(merged.span_id) ?? stringField(merged.spanId);
  const spanId = rawSpanId && /^[0-9a-f]{16}$/i.test(rawSpanId)
    ? rawSpanId.toLowerCase()
    : undefined;
  const rawCorrelationId = stringField(merged.correlation_id) ?? stringField(merged.correlationId);
  const correlationId = rawCorrelationId && REQUEST_ID_RE.test(rawCorrelationId)
    ? rawCorrelationId
    : undefined;
  const service = normalizeName(merged.service ?? merged.appname, "unknown", SERVICE);
  const event = normalizeName(merged.event, "app.log", EVENT);
  const severity = normalizeSeverity(merged.severity ?? merged.level ?? merged.severity_text);
  const duration = typeof merged.duration_ms === "number"
    ? merged.duration_ms
    : typeof merged.durationMs === "number"
    ? merged.durationMs
    : undefined;
  const result: NormalizedLogEvent = {
    id: redactText(String(row.id ?? `${timestamp}:${index}`), 128),
    timestamp,
    severity,
    event,
    service,
    message,
  };
  const rawServiceVersion = stringField(merged.service_version) ??
    stringField(merged.serviceVersion);
  const serviceVersion = rawServiceVersion && redactText(rawServiceVersion, 128);
  const rawRevision = stringField(merged.deployment_revision) ??
    stringField(merged.deploymentRevision);
  const revision = rawRevision && redactText(rawRevision, 128);
  if (serviceVersion) result.service_version = serviceVersion;
  if (revision) result.deployment_revision = revision;
  if (traceId) result.trace_id = traceId;
  if (spanId) result.span_id = spanId;
  if (requestId) result.request_id = requestId;
  if (correlationId) result.correlation_id = correlationId;
  if (typeof duration === "number" && Number.isFinite(duration)) result.duration_ms = duration;
  const http = selectHttp(merged.http);
  if (http) result.http = http;
  const error = selectError(merged.error);
  if (error) result.error = error;
  return result;
}

export function filterEvents(
  events: NormalizedLogEvent[],
  filters: LogFilters,
): NormalizedLogEvent[] {
  return events.filter((event) => {
    if (filters.service && event.service !== filters.service.toLowerCase()) return false;
    if (filters.severity && event.severity !== filters.severity) return false;
    if (filters.event && event.event !== filters.event.toLowerCase()) return false;
    if (filters.request_id && event.request_id !== filters.request_id) return false;
    if (filters.trace_id && event.trace_id?.toLowerCase() !== filters.trace_id.toLowerCase()) {
      return false;
    }
    return true;
  });
}

function extractRows(payload: unknown): Record<string, unknown>[] {
  const root = payload as Record<string, unknown> | null;
  const candidates = [
    payload,
    root?.data,
    root?.result,
    root?.rows,
    (root?.data as Record<string, unknown> | undefined)?.rows,
    (root?.result as Record<string, unknown> | undefined)?.rows,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate as Record<string, unknown>[];
  }
  return [];
}

export async function queryLogflare(
  filters: LogFilters,
  config: LogflareConfig,
): Promise<LogQueryResult> {
  const fetchImpl = config.fetchImpl ?? fetch;
  // A request/trace lookup is targeted at the application level. A single
  // newest-first page can miss the target on a busy source, so walk a bounded
  // number of older pages until the id is found or the window is exhausted.
  // The SQL remains fixed; this only narrows the timestamp window.
  const targetPages = filters.request_id || filters.trace_id ? 5 : 1;
  let pageUntil = filters.until;
  let scanned = 0;
  let pageWasFull = false;
  const found: NormalizedLogEvent[] = [];
  const seenIds = new Set<string>();

  for (let page = 0; page < targetPages; page++) {
    const url = new URL("/api/query", config.url);
    url.searchParams.set(
      "sql",
      buildLogflareSql(config.source, filters.since, pageUntil, config.fetchLimit),
    );
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { "x-api-key": config.token, accept: "application/json" },
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch {
      throw new OpsError("OPS_LOGS_UNAVAILABLE", 503, "The log store is unavailable");
    }
    if (!response.ok) {
      throw new OpsError("OPS_LOGS_UNAVAILABLE", 503, "The log store rejected the query");
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new OpsError("OPS_LOGS_UNAVAILABLE", 503, "The log store returned an invalid response");
    }
    const rows = extractRows(payload);
    scanned += rows.length;
    const normalized = rows.map((row, index) => normalizeLogRow(row, index));
    for (const event of filterEvents(normalized, filters)) {
      if (seenIds.has(event.id)) continue;
      seenIds.add(event.id);
      found.push(event);
    }
    pageWasFull = rows.length >= config.fetchLimit;

    if (found.length >= filters.limit || rows.length < config.fetchLimit) break;
    if (page === targetPages - 1) break;

    const oldest = normalized[normalized.length - 1];
    const oldestTime = oldest ? Date.parse(oldest.timestamp) : NaN;
    if (!Number.isFinite(oldestTime) || oldestTime <= filters.since.getTime()) break;
    const nextUntil = new Date(oldestTime);
    // Inclusive boundary plus dedupe avoids skipping all rows that share the
    // oldest millisecond. If the boundary cannot move, the rest of that
    // millisecond was beyond the fetch bound: report truncation, never a
    // silent "no events".
    if (nextUntil.getTime() >= pageUntil.getTime()) {
      pageWasFull = true;
      break;
    }
    pageUntil = nextUntil;
  }

  return {
    events: found.slice(0, filters.limit),
    scanned,
    truncated: found.length > filters.limit || pageWasFull,
    source: config.source,
    window: { since: filters.since.toISOString(), until: filters.until.toISOString() },
  };
}

export { extractRows };
