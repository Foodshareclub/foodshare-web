/**
 * Request Context and Distributed Tracing
 *
 * Provides request-scoped context that flows through the entire request lifecycle.
 * Used for:
 * - Request ID tracking
 * - Correlation ID for distributed tracing
 * - Performance timing
 * - User/platform identification
 */

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Context available throughout a request lifecycle
 */
export interface RequestContext {
  /** Unique identifier for this request */
  requestId: string;
  /** Correlation ID for tracing across services (from header or generated) */
  correlationId: string;
  /** W3C trace ID (32 lowercase hex characters), from traceparent or generated */
  traceId: string;
  /** W3C span ID (16 lowercase hex characters), from traceparent or generated */
  spanId: string;
  /** Request start time (performance.now()) */
  startTime: number;
  /** Request start timestamp (Date) */
  startTimestamp: Date;
  /** Authenticated user ID (set after auth) */
  userId?: string;
  /** Client platform (ios, android, web) */
  platform?: "ios" | "android" | "web" | "unknown";
  /** Client app version */
  appVersion?: string;
  /** Function/service name */
  service?: string;
  /**
   * True once a cache layer served this request's data (shared EdgeCache,
   * translation L1/L2, ui-strings map). Stamped by the cache layers via
   * `markCacheHit()` and read by the metrics writer so
   * `metrics.api_requests.cache_hit` reflects the real per-request outcome
   * instead of the column default (t_3e5f4baa audit: the writer never
   * stamped it, so 100% of rows read false while the caches demonstrably
   * served hits).
   */
  cacheHit?: boolean;
  /** Additional context data */
  metadata: Record<string, unknown>;
  /** Span count for this request (spans stored in performance.ts) */
  spanCount?: number;
}

// Async requests interleave within the same isolate. Scope context to the
// execution chain so another request cannot replace its user or trace ID.
const contextStorage = new AsyncLocalStorage<RequestContext | null>();

/**
 * Generate a unique request ID
 */
function generateRequestId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 11);
  return `req_${timestamp}_${random}`;
}

/** 32 lowercase hex characters for a W3C trace ID. */
function generateTraceId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/** 16 lowercase hex characters for a W3C span ID. */
function generateSpanId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

/**
 * Parse a W3C traceparent header. The version, trace id, span id and flags
 * must have the documented lengths and character sets; malformed input starts
 * a new trace rather than putting an attacker-controlled value into every log.
 */
function parseTraceparent(
  header: string | null,
): { traceId: string } | null {
  if (!header) return null;
  const match = header.trim().match(
    /^(?!ff)[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i,
  );
  if (!match) return null;
  const traceId = match[1].toLowerCase();
  if (/^0+$/.test(traceId) || /^0+$/.test(match[2])) return null;
  // A child span must create a new span id. The incoming span is the parent;
  // reusing it makes the response and every downstream call point at the
  // caller's span instead of this request.
  return { traceId };
}

/**
 * Parse the `x-trace-id` fallback carrier: 32 lowercase hex, never all
 * zeros. The edge runtime gateway (observed in v1.79.2) can drop or
 * rewrite an inbound W3C `traceparent` before the worker sees it
 * (supabase/edge-runtime#739), so clients also send the same trace id in
 * `x-trace-id`, which the runtime leaves untouched. A well-formed
 * `traceparent` still wins; malformed input in either carrier starts a
 * new trace rather than putting an attacker-controlled value into every
 * log.
 */
function parseTraceIdHeader(
  header: string | null,
): { traceId: string } | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^[0-9a-f]{32}$/i.test(trimmed)) return null;
  const traceId = trimmed.toLowerCase();
  if (/^0+$/.test(traceId)) return null;
  return { traceId };
}

/**
 * Detect platform from User-Agent or custom header
 */
function detectPlatform(
  request: Request,
): "ios" | "android" | "web" | "unknown" {
  // Check custom header first
  const clientPlatform = request.headers.get("x-client-platform")
    ?.toLowerCase();
  if (
    clientPlatform === "ios" || clientPlatform === "android" ||
    clientPlatform === "web"
  ) {
    return clientPlatform;
  }

  // Fall back to User-Agent detection
  const userAgent = request.headers.get("user-agent")?.toLowerCase() || "";

  if (userAgent.includes("foodshare") && userAgent.includes("ios")) {
    return "ios";
  }
  if (userAgent.includes("foodshare") && userAgent.includes("android")) {
    return "android";
  }
  if (userAgent.includes("iphone") || userAgent.includes("ipad")) return "ios";
  if (userAgent.includes("android")) return "android";
  if (
    userAgent.includes("mozilla") || userAgent.includes("chrome") ||
    userAgent.includes("safari")
  ) {
    return "web";
  }

  return "unknown";
}

/**
 * Create a new request context from an incoming request
 *
 * @example
 * ```typescript
 * Deno.serve(async (req) => {
 *   const ctx = createContext(req, "my-function");
 *   // ctx is now available throughout the request
 * });
 * ```
 */
export function createContext(
  request: Request,
  service?: string,
): RequestContext {
  const correlationId = request.headers.get("x-correlation-id") ||
    request.headers.get("x-request-id") ||
    generateRequestId();
  // Carrier precedence: a 32-hex x-correlation-id first, then an intact
  // W3C traceparent, then x-trace-id. The web clients sign requests with
  // their trace id in x-correlation-id, which the Cloudflare edge passes
  // through untouched; traceparent/x-trace-id can be dropped or rewritten
  // in front of the origin (edge-runtime#739 mechanism, observed in
  // v1.79.2; Cloudflare Traces may also substitute its own traceparent).
  // A 32-hex correlation id is the web signature — other clients'
  // correlation formats never match, and malformed carriers start a new
  // trace rather than putting an attacker-controlled value into every log.
  const traceparent = parseTraceIdHeader(request.headers.get("x-correlation-id")) ??
    parseTraceparent(request.headers.get("traceparent")) ??
    parseTraceIdHeader(request.headers.get("x-trace-id"));

  const context: RequestContext = {
    requestId: generateRequestId(),
    correlationId,
    traceId: traceparent?.traceId ?? generateTraceId(),
    spanId: generateSpanId(),
    startTime: performance.now(),
    startTimestamp: new Date(),
    platform: detectPlatform(request),
    appVersion: request.headers.get("x-app-version") || undefined,
    service,
    metadata: {},
  };

  contextStorage.enterWith(context);
  return context;
}

/**
 * Get the current request context
 * Returns null if no context has been created for this request
 */
export function getContext(): RequestContext | null {
  return contextStorage.getStore() ?? null;
}

/**
 * Get context or throw if not available
 */
export function requireContext(): RequestContext {
  const currentContext = getContext();
  if (!currentContext) {
    throw new Error(
      "Request context not initialized. Call createContext first.",
    );
  }
  return currentContext;
}

/**
 * Update the current context with new values
 */
export function updateContext(
  updates: Partial<Omit<RequestContext, "requestId" | "startTime">>,
): void {
  const currentContext = getContext();
  if (!currentContext) {
    throw new Error(
      "Request context not initialized. Call createContext first.",
    );
  }

  if (updates.userId !== undefined) currentContext.userId = updates.userId;
  if (updates.traceId !== undefined) currentContext.traceId = updates.traceId;
  if (updates.spanId !== undefined) currentContext.spanId = updates.spanId;
  if (updates.platform !== undefined) {
    currentContext.platform = updates.platform;
  }
  if (updates.appVersion !== undefined) {
    currentContext.appVersion = updates.appVersion;
  }
  if (updates.service !== undefined) currentContext.service = updates.service;
  if (updates.metadata) {
    currentContext.metadata = {
      ...currentContext.metadata,
      ...updates.metadata,
    };
  }
}

/**
 * Set the authenticated user ID in context
 */
export function setUserId(userId: string): void {
  const currentContext = getContext();
  if (currentContext) {
    currentContext.userId = userId;
  }
}

/**
 * Mark the current request as served (at least partly) from a cache layer.
 *
 * Idempotent and context-free safe: outside a request (cron, tests, startup)
 * there is nothing to stamp, so it is a no-op rather than an error. The
 * metrics writer reads this flag when it records the request.
 */
export function markCacheHit(): void {
  const currentContext = getContext();
  if (currentContext) {
    currentContext.cacheHit = true;
  }
}

/**
 * Add metadata to the current context
 */
export function addMetadata(key: string, value: unknown): void {
  const currentContext = getContext();
  if (currentContext) {
    currentContext.metadata[key] = value;
  }
}

/**
 * Get elapsed time since request start in milliseconds
 */
export function getElapsedMs(): number {
  const currentContext = getContext();
  if (!currentContext) return 0;
  return Math.round(performance.now() - currentContext.startTime);
}

/**
 * Clear the current context (call at end of request)
 */
export function clearContext(): void {
  contextStorage.enterWith(null);
}

/**
 * Execute a function with a specific context
 * Useful for background tasks or async operations
 */
export async function withContext<T>(
  context: RequestContext,
  fn: () => Promise<T>,
): Promise<T> {
  return await contextStorage.run(context, fn);
}

/**
 * Get headers to propagate context to downstream services
 */
export function getContextHeaders(): Record<string, string> {
  const ctx = getContext();
  if (!ctx) return {};

  const headers: Record<string, string> = {
    "X-Request-Id": ctx.requestId,
    "X-Correlation-Id": ctx.correlationId,
    "X-Trace-Id": ctx.traceId,
    "X-Span-Id": ctx.spanId,
    traceparent: `00-${ctx.traceId}-${ctx.spanId}-01`,
  };

  if (ctx.platform) headers["X-Client-Platform"] = ctx.platform;
  if (ctx.appVersion) headers["X-App-Version"] = ctx.appVersion;
  if (ctx.userId) headers["X-User-Id"] = ctx.userId;

  return headers;
}

/**
 * Get standard response headers including context
 */
export function getResponseHeaders(
  additionalHeaders?: Record<string, string>,
): Record<string, string> {
  const ctx = getContext();

  return {
    "Content-Type": "application/json",
    ...(ctx && {
      "X-Request-Id": ctx.requestId,
      "X-Correlation-Id": ctx.correlationId,
      "X-Trace-Id": ctx.traceId,
      "X-Span-Id": ctx.spanId,
      traceparent: `00-${ctx.traceId}-${ctx.spanId}-01`,
      "X-Response-Time": `${getElapsedMs()}ms`,
    }),
    ...additionalHeaders,
  };
}

/**
 * Middleware-style wrapper that creates context and cleans up
 *
 * @example
 * ```typescript
 * Deno.serve(handleWithContext("my-function", async (req, ctx) => {
 *   // ctx is automatically created and cleaned up
 *   return new Response(JSON.stringify({ requestId: ctx.requestId }));
 * }));
 * ```
 */
export function handleWithContext(
  service: string,
  handler: (request: Request, context: RequestContext) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return (request: Request) =>
    contextStorage.run(null, () => {
      const ctx = createContext(request, service);
      return handler(request, ctx);
    });
}
