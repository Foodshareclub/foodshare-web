/**
 * Structured Logging Module
 *
 * Provides consistent JSON logging across all edge functions with:
 * - Automatic request context inclusion
 * - Log levels (debug, info, warn, error)
 * - Sensitive data redaction
 * - Performance timing
 */

import { getContext, getElapsedMs } from "./context.ts";
import * as Sentry from "@sentry/deno";

// Initialize Sentry
// Note: SENTRY_DSN should be set in the Supabase Edge Function Secrets
// (flows from the SENTRY_DSN repo secret via deploy). Without it this block
// is skipped and capture* calls below become silent no-ops.
if (Deno.env.get("SENTRY_DSN")) {
  const branch = Deno.env.get("GIT_BRANCH") || Deno.env.get("GITHUB_REF_NAME") || "";
  const isProd = (Deno.env.get("SENTRY_ENVIRONMENT") ||
    Deno.env.get("ENVIRONMENT") || "production").toLowerCase() === "production";
  Sentry.init({
    dsn: Deno.env.get("SENTRY_DSN"),
    environment: Deno.env.get("SENTRY_ENVIRONMENT") ||
      Deno.env.get("ENVIRONMENT") ||
      (branch === "main" ? "production" : branch ? "staging" : "production"),
    // Release links events to commits/PRs (suspect commits, resolve-on-merge).
    // Injected at deploy time (SENTRY_RELEASE = git SHA via backend.yml); unset locally.
    release: Deno.env.get("SENTRY_RELEASE"),
    // 10% tracing in prod (errors still capture at 100%), 100% elsewhere.
    tracesSampleRate: isProd ? 0.1 : 1.0,
    // Enrich every event with release/PR metadata for Sentry → GitHub linking.
    beforeSend(event) {
      event.tags = {
        ...event.tags,
        release: Deno.env.get("SENTRY_RELEASE") || "local",
        service: Deno.env.get("SERVICE_NAME") || "edge-function",
      };
      return event;
    },
  });
}

export type LogLevel = "debug" | "info" | "warn" | "error";

/** Version of the machine-readable event envelope. Additive changes only. */
export const LOG_SCHEMA_VERSION = "1.0";

/** Maximum message length in the envelope; the reader applies the same bound. */
const MAX_MESSAGE_LENGTH = 2_000;

const TEXT_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const TEXT_SECRET =
  /\b(password|passwd|token|secret|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key|credential)\s*[:=]\s*(?!Bearer\b)[^&\s,;]+/gi;
const TEXT_QUERY =
  /([?&](?:token|key|secret|password|access_token|refresh_token|client_secret)=)[^&\s]+/gi;
const TEXT_KNOWN_KEY = /\b(?:sk|pk|rk)[_-][A-Za-z0-9_-]{8,}\b/g;
const RESERVED_EVENT = /^[a-z0-9][a-z0-9._-]{0,95}$/i;
const SECRET_KEY =
  /(password|passwd|token|secret|authorization|api[_-]?key|credential|private[_-]?key)/i;

function sanitizeText(value: string): string {
  return value
    .replace(/\r\n?|\n/g, " ")
    .replace(TEXT_BEARER, "Bearer [REDACTED]")
    .replace(TEXT_KNOWN_KEY, "[REDACTED]")
    .replace(TEXT_QUERY, "$1[REDACTED]")
    .replace(TEXT_SECRET, "$1=[REDACTED]");
}

function sanitizeMessage(message: string): string {
  return sanitizeText(message)
    .replace(/\r\n?|\n/g, " ")
    .slice(0, MAX_MESSAGE_LENGTH);
}

/**
 * Standard log entry format.
 *
 * The snake_case fields are the agent-facing contract documented in
 * `docs/ADR_OPS_CONTROL_PLANE_2026-12-07.md`. The camelCase aliases remain for
 * existing log consumers and dashboards.
 */
export interface LogEntry {
  schema_version: string;
  timestamp: string;
  severity: LogLevel;
  level: LogLevel;
  message: string;
  event?: string;
  service?: string;
  service_version?: string;
  deployment_revision?: string;
  trace_id?: string;
  span_id?: string;
  request_id?: string;
  correlation_id?: string;
  duration_ms?: number;
  serviceVersion?: string;
  deploymentRevision?: string;
  requestId?: string;
  correlationId?: string;
  actor?: string;
  user_id_hash?: string;
  platform?: string;
  durationMs?: number;
  error?: {
    name: string;
    message: string;
    stack?: string;
    code?: string;
  };
  [key: string]: unknown;
}

/**
 * Logger configuration
 */
export interface LoggerConfig {
  /** Minimum log level to output */
  minLevel: LogLevel;
  /** Service name to include in all logs */
  service?: string;
  /** Whether to include stack traces in error logs */
  includeStackTrace: boolean;
  /** Fields to redact from logs */
  redactFields: string[];
  /** Whether to pretty print (dev only) */
  prettyPrint: boolean;
}

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const DEFAULT_REDACT_FIELDS = [
  "password",
  "token",
  "apiKey",
  "api_key",
  "secret",
  "authorization",
  "bearer",
  "credential",
  "private_key",
  "privateKey",
  "accessToken",
  "access_token",
  "refreshToken",
  "refresh_token",
];

let config: LoggerConfig = {
  minLevel: "info",
  // Agent-facing logs are one line. A stack belongs in Sentry's exception,
  // not in the searchable envelope; a caller can opt back in explicitly.
  includeStackTrace: false,
  redactFields: DEFAULT_REDACT_FIELDS,
  prettyPrint: false,
};

/**
 * Configure the logger
 */
export function configureLogger(options: Partial<LoggerConfig>): void {
  config = { ...config, ...options };
}

/**
 * Redact sensitive fields from an object
 */
function redactSensitive(obj: unknown, depth = 0): unknown {
  if (depth > 10) return "[MAX_DEPTH]";
  if (obj === null || obj === undefined) return obj;

  if (typeof obj === "string") {
    return sanitizeText(obj);
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => redactSensitive(item, depth + 1));
  }

  if (typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();
      if (
        SECRET_KEY.test(key) ||
        config.redactFields.some((field) => lowerKey.includes(field.toLowerCase()))
      ) {
        result[key] = "[REDACTED]";
      } else {
        result[key] = redactSensitive(value, depth + 1);
      }
    }
    return result;
  }

  return obj;
}

/**
 * Format an error for logging
 */
function formatError(error: unknown): LogEntry["error"] | undefined {
  if (!error) return undefined;

  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: config.includeStackTrace ? error.stack : undefined,
      code: (error as Error & { code?: string }).code,
    };
  }

  return {
    name: "UnknownError",
    message: String(error),
  };
}

/**
 * Check if log level should be output
 */
function shouldLog(level: LogLevel): boolean {
  return LOG_LEVEL_PRIORITY[level] >= LOG_LEVEL_PRIORITY[config.minLevel];
}

/**
 * A stable, non-reversible pseudonym for a user id. This is not a password
 * hash; it exists so an operator can correlate one user's events without the
 * raw identifier being searchable in the log store. The UUID space is 122 bits,
 * so a 64-bit FNV pair is collision-resistant enough for this purpose.
 */
function hashUserId(value: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b ^ code, 2246822519);
  }
  return `u_${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Create a log entry with context
 */
function createLogEntry(
  level: LogLevel,
  message: string,
  data?: Record<string, unknown>,
): LogEntry {
  const ctx = getContext();

  const serviceVersion = Deno.env.get("SERVICE_VERSION") ||
    Deno.env.get("GIT_SHA") || undefined;
  const deploymentRevision = Deno.env.get("SENTRY_RELEASE") ||
    Deno.env.get("GITHUB_SHA") || undefined;
  const durationMs = ctx ? getElapsedMs() : undefined;

  const safeMessage = sanitizeMessage(message);
  // The context is authoritative; a legacy caller may still pass userId in data.
  // Read it before redaction so a UUID is not replaced by a placeholder and then
  // hashed (which would collapse every user to the same pseudonym).
  const dataUserId = data && typeof data.userId === "string"
    ? data.userId
    : data && typeof data.user_id === "string"
    ? data.user_id
    : undefined;
  const effectiveUserId = ctx?.userId ?? dataUserId;
  const entry: LogEntry = {
    schema_version: LOG_SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    severity: level,
    level,
    event: "app.log",
    message: safeMessage,
    service: config.service || ctx?.service,
    service_version: serviceVersion,
    deployment_revision: deploymentRevision,
    trace_id: ctx?.traceId,
    span_id: ctx?.spanId,
    request_id: ctx?.requestId,
    correlation_id: ctx?.correlationId,
    duration_ms: durationMs,
    serviceVersion,
    deploymentRevision,
    requestId: ctx?.requestId,
    correlationId: ctx?.correlationId,
    actor: effectiveUserId ? "user" : undefined,
    user_id_hash: effectiveUserId ? hashUserId(effectiveUserId) : undefined,
    platform: ctx?.platform,
    durationMs,
  };

  // Add additional data with redaction
  if (data) {
    const payload: Record<string, unknown> = { ...data };
    delete payload.userId;
    delete payload.user_id;
    const redacted = redactSensitive(payload) as Record<string, unknown>;
    Object.assign(entry, redacted);
  }

  // The envelope owns its reserved fields. Data may add domain fields, but it
  // cannot spoof trace/request identity, severity, revision or the summary.
  entry.schema_version = LOG_SCHEMA_VERSION;
  entry.timestamp = new Date().toISOString();
  entry.severity = level;
  entry.level = level;
  entry.message = safeMessage;
  entry.service = config.service || ctx?.service;
  entry.service_version = serviceVersion;
  entry.deployment_revision = deploymentRevision;
  entry.trace_id = ctx?.traceId;
  entry.span_id = ctx?.spanId;
  entry.request_id = ctx?.requestId;
  entry.correlation_id = ctx?.correlationId;
  entry.duration_ms = durationMs;
  entry.serviceVersion = serviceVersion;
  entry.deploymentRevision = deploymentRevision;
  entry.requestId = ctx?.requestId;
  entry.correlationId = ctx?.correlationId;
  entry.platform = ctx?.platform;
  entry.durationMs = durationMs;
  entry.user_id_hash = effectiveUserId ? hashUserId(effectiveUserId) : undefined;
  entry.actor = effectiveUserId ? "user" : entry.actor;
  if (typeof entry.event !== "string" || !RESERVED_EVENT.test(entry.event)) {
    entry.event = "app.log";
  }
  delete entry.userId;
  delete entry.user_id;
  if (
    !config.includeStackTrace && entry.error && typeof entry.error === "object" &&
    !Array.isArray(entry.error)
  ) {
    const error = entry.error as Record<string, unknown>;
    delete error.stack;
    delete error.details;
  }

  // Clean undefined values
  Object.keys(entry).forEach((key) => {
    if (entry[key] === undefined) {
      delete entry[key];
    }
  });

  return entry;
}

/**
 * Output a log entry
 */
function output(entry: LogEntry): void {
  const json = config.prettyPrint ? JSON.stringify(entry, null, 2) : JSON.stringify(entry);

  switch (entry.level) {
    case "error":
      console.error(json);
      break;
    case "warn":
      console.warn(json);
      break;
    default:
      console.log(json);
  }
}

/**
 * Log at debug level
 */
export function debug(message: string, data?: Record<string, unknown>): void {
  if (!shouldLog("debug")) return;
  output(createLogEntry("debug", message, data));
}

/**
 * Log at info level
 */
export function info(message: string, data?: Record<string, unknown>): void {
  if (!shouldLog("info")) return;
  output(createLogEntry("info", message, data));
}

/**
 * Log at warn level
 */
export function warn(message: string, data?: Record<string, unknown>): void {
  if (!shouldLog("warn")) return;
  output(createLogEntry("warn", message, data));
}

/**
 * Log at error level
 */
export function error(
  message: string,
  errorOrData?: Error | Record<string, unknown>,
  data?: Record<string, unknown>,
): void {
  if (!shouldLog("error")) return;

  let logData = data || {};
  let sentryError: Error | undefined;

  if (errorOrData instanceof Error) {
    logData = { ...logData, error: formatError(errorOrData) };
    sentryError = errorOrData;
  } else if (errorOrData) {
    logData = { ...errorOrData, ...logData };
  }

  // Send to Sentry if available
  if (sentryError) {
    Sentry.captureException(sentryError, {
      extra: logData,
    });
  } else {
    Sentry.captureMessage(message, {
      level: "error",
      extra: logData,
    });
  }

  output(createLogEntry("error", message, logData));
}

/**
 * Log a request start
 */
export function logRequest(
  method: string,
  path: string,
  data?: Record<string, unknown>,
): void {
  info("Request received", {
    event: "http.request.started",
    http: { method, route: path },
    ...data,
  });
}

/**
 * Log a request completion
 */
export function logResponse(
  statusCode: number,
  data?: Record<string, unknown>,
): void {
  const level = statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info";
  const message = statusCode >= 400 ? "Request failed" : "Request completed";

  if (!shouldLog(level)) return;
  output(createLogEntry(level, message, {
    event: statusCode >= 400 ? "http.request.failed" : "http.request.completed",
    http: { status_code: statusCode },
    ...data,
  }));
}

/**
 * Log an external service call
 */
export function logExternalCall(
  service: string,
  operation: string,
  data?: Record<string, unknown>,
): void {
  info(`External call: ${service}`, {
    externalService: service,
    operation,
    ...data,
  });
}

/**
 * Log with timing - returns a function to call when done
 *
 * @example
 * ```typescript
 * const done = logger.time("database query");
 * await db.query(...);
 * done({ rowCount: 42 });
 * ```
 */
export function time(
  operation: string,
): (data?: Record<string, unknown>) => void {
  const start = performance.now();

  return (data?: Record<string, unknown>) => {
    const durationMs = Math.round(performance.now() - start);
    info(`${operation} completed`, {
      operation,
      operationDurationMs: durationMs,
      ...data,
    });
  };
}

/**
 * Create a child logger with additional context
 */
export function child(context: Record<string, unknown>): {
  debug: (message: string, data?: Record<string, unknown>) => void;
  info: (message: string, data?: Record<string, unknown>) => void;
  warn: (message: string, data?: Record<string, unknown>) => void;
  error: (
    message: string,
    errorOrData?: Error | Record<string, unknown>,
    data?: Record<string, unknown>,
  ) => void;
} {
  return {
    debug: (message: string, data?: Record<string, unknown>) =>
      debug(message, { ...context, ...data }),
    info: (message: string, data?: Record<string, unknown>) =>
      info(message, { ...context, ...data }),
    warn: (message: string, data?: Record<string, unknown>) =>
      warn(message, { ...context, ...data }),
    error: (
      message: string,
      errorOrData?: Error | Record<string, unknown>,
      data?: Record<string, unknown>,
    ) => error(message, errorOrData, { ...context, ...data }),
  };
}

/**
 * Default logger export for convenient use
 */
export const logger = {
  debug,
  info,
  warn,
  error,
  time,
  child,
  logRequest,
  logResponse,
  logExternalCall,
  configure: configureLogger,
};

export default logger;
