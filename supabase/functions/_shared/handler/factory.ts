/**
 * API Handler Factory
 *
 * `createAPIHandler` — enterprise request pipeline (CORS, CSRF, auth,
 * validation, rate limiting, idempotency, versioning, observability).
 * Extracted from `_shared/api-handler.ts` — no logic changes.
 */

import { AppError, AuthenticationError, ERROR_CODES, RateLimitError } from "../errors.ts";
import { buildErrorResponse, buildSuccessResponse } from "../response-adapter.ts";
import { logger } from "../logger.ts";
import { trackError } from "../error-tracking.ts";
import { checkMemoryUsage, clearSpans, getSpans, type Span, trackRequest } from "../performance.ts";
import { CsrfError, type CsrfOptions, validateCsrf } from "../csrf.ts";
import { checkDistributedRateLimit } from "../rate-limiter.ts";
import { getSecret, loadAllSecrets } from "../vault.ts";
import { clearContext, handleWithContext, setUserId } from "../context.ts";
import { getCorsHeaders, handleCorsPreflight } from "../cors.ts";
import { authenticateOptionalRequest, resolveAuthentication } from "./auth.ts";
import { verifyServiceAuth } from "../service-auth.ts";
import { checkIdempotencyKey, storeIdempotencyKey } from "./idempotency.ts";
import { parseQueryParams, parseRequestBody } from "./body-parser.ts";
import { validateWithSchema } from "./validation.ts";
import { extractPathParams } from "./path-params.ts";
import { checkInMemoryRateLimit, getRateLimitKey } from "./rate-limit.ts";
import { addStandardHeaders } from "./headers.ts";
import { getRequestedVersion } from "./versioning.ts";
import { createSupabaseClient } from "./supabase-factory.ts";
import type { APIHandlerConfig, HandlerContext, HttpMethod } from "./types.ts";

// Global vault cache presence tracker
let vaultLoaded = false;

// Check memory usage at most once per 60 seconds (avoid syscall overhead)
let lastMemoryCheckTime = 0;

/**
 * RFC 9110 §9.3.2: HEAD is identical to GET except that the server MUST NOT
 * send content. Serve it through the GET pipeline with a GET-shaped request so
 * every handler, auth path, rate-limit skip and conditional-request check sees
 * exactly what a GET would; the wrapper below strips the body on the way out.
 */
function asGetRequest(request: Request): Request {
  if (request.method !== "HEAD") return request;
  return new Request(request.url, {
    method: "GET",
    headers: request.headers,
    redirect: request.redirect,
    signal: request.signal,
  });
}

/** Drop the representation from a HEAD response while keeping its metadata. */
function withoutBody(response: Response): Response {
  if (
    response.status === 101 || response.status === 204 || response.status === 304
  ) {
    return response;
  }
  const headers = new Headers(response.headers);
  // The suppressed body's length is not known without materialising it, and
  // RFC 9110 permits omitting it rather than announcing a misleading zero.
  headers.delete("Content-Length");
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const METHOD_ORDER = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

/**
 * Create an API handler with full enterprise features
 */
export function createAPIHandler(config: APIHandlerConfig) {
  const {
    service,
    requireAuth = true,
    skipOptionalAuth = false,
    version = "1",
    pathPattern,
    routes,
    rateLimit,
    checkRateLimit,
    additionalOrigins,
    supportedVersions: _supportedVersions,
    deprecatedVersions,
    csrf = true, // CSRF protection enabled by default
    maxBodySize,
  } = config;

  const serviceHandler = handleWithContext(service, async (request, ctx): Promise<Response> => {
    const corsHeaders = getCorsHeaders(request, additionalOrigins);
    const perfTracker = trackRequest(service);

    // Ensure Vault is loaded (warm cache)
    if (!vaultLoaded) {
      try {
        // Only a completed load counts. A total outage leaves this false, so
        // a later request retries it instead of keeping the isolate on the
        // environment fallback for its whole life.
        vaultLoaded = await loadAllSecrets();
      } catch (err) {
        logger.error("Vault pre-load failed", { error: err });
      }
    }

    // Check memory usage at most once per 60 seconds (avoid syscall overhead)
    const now = Date.now();
    if (now - lastMemoryCheckTime > 60_000) {
      checkMemoryUsage();
      lastMemoryCheckTime = now;
    }

    try {
      // Handle preflight
      if (request.method === "OPTIONS") {
        return handleCorsPreflight(request, additionalOrigins);
      }

      // Check method is supported
      const method = request.method.toUpperCase() as HttpMethod;
      const routeConfig = routes[method];

      if (!routeConfig) {
        const routableMethods = Object.keys(routes).filter((m) => m !== "OPTIONS");
        // GET implies HEAD, and every route answers OPTIONS. RFC 9110 §15.5.6
        // requires a 405 to name the methods the target does support.
        const allowed = new Set<string>(routableMethods);
        if (allowed.has("GET")) allowed.add("HEAD");
        allowed.add("OPTIONS");
        const methodNotAllowed = buildErrorResponse(
          new AppError(
            `Method ${method} not allowed. Use: ${routableMethods.join(", ")}`,
            "METHOD_NOT_ALLOWED",
            405,
          ),
          corsHeaders,
          { version },
        );
        methodNotAllowed.headers.set(
          "Allow",
          METHOD_ORDER.filter((m) => allowed.has(m)).join(", "),
        );
        return methodNotAllowed;
      }

      // CSRF protection for mutation methods (POST, PUT, PATCH, DELETE)
      if (csrf && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        const csrfOptions: CsrfOptions = typeof csrf === "object" ? csrf : {};
        csrfOptions.additionalOrigins = [
          ...(csrfOptions.additionalOrigins || []),
          ...(additionalOrigins || []),
        ];

        const csrfResult = validateCsrf(request, csrfOptions);
        if (!csrfResult.valid) {
          logger.warn("CSRF validation failed", {
            reason: csrfResult.reason,
            origin: request.headers.get("origin"),
            referer: request.headers.get("referer"),
          });
          return buildErrorResponse(
            new AppError(
              "Request blocked: origin validation failed",
              "CSRF_VALIDATION_FAILED",
              403,
            ),
            corsHeaders,
            { version },
          );
        }
      }

      // Check API version deprecation
      const requestedVersion = getRequestedVersion(request);
      const deprecationInfo = deprecatedVersions?.find((d) => d.version === requestedVersion);

      // Create Supabase client
      const authHeader = request.headers.get("authorization");
      let supabase = createSupabaseClient(authHeader);

      // Authenticate if required
      const routeRequiresAuth = routeConfig.requireAuth ?? requireAuth;
      let userId: string | null = null;

      const authUnavailableResponse = (scope: "Required" | "Optional") => {
        // A temporary GoTrue failure is not proof that the bearer is bad.
        // A 401 would tell the client to discard a valid session; fail closed
        // with a retryable response instead.
        logger.warn(
          `${scope} authentication unavailable; failing closed`,
          { service, path: new URL(request.url).pathname },
        );
        return buildErrorResponse(
          new AppError(
            "Authentication service is temporarily unavailable",
            ERROR_CODES.SERVICE_UNAVAILABLE,
            503,
            { retryable: true },
          ),
          corsHeaders,
          { version },
        );
      };

      if (routeRequiresAuth) {
        // Missing credentials are a client error, not an Auth outage.
        if (!authHeader) {
          return buildErrorResponse(
            new AuthenticationError(),
            corsHeaders,
            { version },
          );
        }

        const requiredAuth = await resolveAuthentication(supabase);

        if (requiredAuth.status === "unavailable") {
          return authUnavailableResponse("Required");
        }

        if (requiredAuth.status !== "authenticated") {
          return buildErrorResponse(
            new AuthenticationError(),
            corsHeaders,
            { version },
          );
        }

        userId = requiredAuth.userId;
        setUserId(userId);
      } else if (authHeader && !skipOptionalAuth) {
        // Optional auth - try to get user but don't require it.
        //
        // A valid service credential is not a user token: GoTrue rejects it,
        // and the anon downgrade below would then strip the service role from
        // every downstream query. Service-auth routes (queue drains, cron
        // sweeps) share this factory, so that downgrade silently turned their
        // RLS-bypassed reads into anon-scoped empties. Verify the credential
        // first and keep the bearer client when it is a service identity.
        if (verifyServiceAuth(request)) {
          // Service identity: no user id, but the bearer must reach PostgREST.
        } else {
          const optionalAuth = await authenticateOptionalRequest(supabase);
          if (optionalAuth.status === "authenticated") {
            userId = optionalAuth.userId;
            setUserId(userId);
          } else if (optionalAuth.status === "invalid") {
            // An expired or malformed bearer must not be forwarded to PostgREST
            // on a public route: it would turn an anonymous read into a 401
            // that the handler reports as a 500. Continue as the anon role.
            supabase = createSupabaseClient(null);
          } else {
            // Switching to the anon key would silently drop a valid user's
            // RLS-scoped data, and continuing without a user id would drop the
            // owner-specific fields the handlers derive from it. Fail closed
            // with a retryable response instead of serving the wrong scope.
            return authUnavailableResponse("Optional");
          }
        }
      }

      // Parse URL and query params
      const url = new URL(request.url);
      const query = parseQueryParams(url);

      // Extract path parameters if pattern is configured
      const params = pathPattern ? extractPathParams(url, pathPattern) : {};

      // Validate query params if schema provided
      const validatedQuery = routeConfig.querySchema
        ? validateWithSchema(routeConfig.querySchema, query, "query parameters")
        : query;

      // Parse and validate body for mutation methods
      let body: unknown = {};
      let rawBody: string | undefined;
      if (["POST", "PUT", "PATCH"].includes(method)) {
        if (config.captureRawBody) {
          // Read a clone first so the signature is checked against the exact
          // bytes sent. Re-serializing `body` would change whitespace and key
          // order and make every valid signature fail.
          rawBody = await request.clone().text();
        }
        body = await parseRequestBody(request, maxBodySize);

        if (routeConfig.schema) {
          body = validateWithSchema(routeConfig.schema, body, "request body");
        }
      }

      // Get idempotency key
      const idempotencyKey = request.headers.get("x-idempotency-key");

      // Check idempotency for supported routes
      if (idempotencyKey && routeConfig.idempotent) {
        const idempotencyCheck = await checkIdempotencyKey(
          supabase,
          idempotencyKey,
          `${service}:${method}`,
        );

        if (idempotencyCheck.cached && idempotencyCheck.response) {
          logger.info("Returning cached idempotent response", {
            idempotencyKey,
          });
          return buildSuccessResponse(idempotencyCheck.response, corsHeaders, {
            version,
          });
        }
      }

      // Build handler context
      const handlerContext: HandlerContext = {
        request,
        ctx,
        userId,
        supabase,
        body,
        rawBody,
        query: validatedQuery,
        params,
        headers: request.headers,
        idempotencyKey,
        corsHeaders,
        getSecret,
      };

      // Check built-in rate limit if configured
      if (rateLimit) {
        const shouldSkip = rateLimit.skip?.(handlerContext) ?? false;

        if (!shouldSkip) {
          const rateLimitKey = getRateLimitKey(
            handlerContext,
            rateLimit.keyBy,
            service,
          );

          let rateLimitResult: {
            allowed: boolean;
            remaining: number;
            resetAt: number;
          };

          if (rateLimit.distributed) {
            // Use database-backed distributed rate limiting
            const distributed = await checkDistributedRateLimit(rateLimitKey, {
              limit: rateLimit.limit,
              windowMs: rateLimit.windowMs,
              distributed: true,
              keyPrefix: service,
            });
            rateLimitResult = {
              allowed: distributed.allowed,
              remaining: distributed.remaining,
              resetAt: distributed.resetAt,
            };
          } else {
            rateLimitResult = checkInMemoryRateLimit(
              rateLimitKey,
              rateLimit.limit,
              rateLimit.windowMs,
            );
          }

          // Store rate limit info for response headers
          handlerContext.rateLimitInfo = {
            limit: rateLimit.limit,
            remaining: rateLimitResult.remaining,
            reset: rateLimitResult.resetAt,
          };

          if (!rateLimitResult.allowed) {
            const retryAfterMs = rateLimitResult.resetAt - Date.now();
            const errorResponse = buildErrorResponse(
              new RateLimitError("Rate limit exceeded", retryAfterMs),
              corsHeaders,
              { version, retryAfterMs },
            );
            addStandardHeaders(
              errorResponse,
              ctx,
              handlerContext.rateLimitInfo,
            );
            return errorResponse;
          }
        }
      }

      // Check custom rate limit if configured
      if (checkRateLimit) {
        const rateLimitResponse = await checkRateLimit(handlerContext);
        if (rateLimitResponse) {
          return rateLimitResponse;
        }
      }

      // Execute handler
      const response = await routeConfig.handler(handlerContext);

      // Store idempotency key for successful mutation responses
      if (
        idempotencyKey &&
        routeConfig.idempotent &&
        response.ok &&
        ["POST", "PUT", "PATCH"].includes(method)
      ) {
        try {
          const responseClone = response.clone();
          const responseData = await responseClone.json();
          await storeIdempotencyKey(
            supabase,
            idempotencyKey,
            `${service}:${method}`,
            responseData.data,
          );
        } catch {
          // Non-critical, log and continue
          logger.warn("Failed to store idempotency key", { idempotencyKey });
        }
      }

      // Add standard headers (response time, rate limit, version)
      addStandardHeaders(response, ctx, handlerContext.rateLimitInfo);

      if (!response.headers.has("X-API-Version")) {
        response.headers.set("X-API-Version", version);
      }

      // Add deprecation headers if this version is deprecated
      if (deprecationInfo) {
        response.headers.set("Deprecation", "true");
        response.headers.set("Sunset", deprecationInfo.sunsetDate);
        response.headers.set("X-Deprecation-Warning", deprecationInfo.message);
        logger.warn("Deprecated API version used", {
          version: deprecationInfo.version,
          sunsetDate: deprecationInfo.sunsetDate,
        });
      }

      perfTracker.end(response.status, { endpoint: url.pathname, method });
      logger.info("HTTP request completed", {
        event: "http.request.completed",
        http: {
          method,
          route: url.pathname,
          status_code: response.status,
        },
        duration_ms: Math.round(performance.now() - ctx.startTime),
      });
      return response;
    } catch (error) {
      const appError = error instanceof Error ? error : new Error(String(error));

      // Handle CSRF errors with 403 status
      if (error instanceof CsrfError) {
        perfTracker.end(403, { method: request.method });
        const csrfResponse = buildErrorResponse(
          new AppError(error.message, "CSRF_VALIDATION_FAILED", 403),
          corsHeaders,
          { version },
        );
        addStandardHeaders(csrfResponse, ctx);
        return csrfResponse;
      }

      // Track error for monitoring
      trackError(appError, {
        service,
        method: request.method,
        url: request.url,
      });

      const statusCode = error instanceof AppError ? error.statusCode : 500;
      perfTracker.end(statusCode, { method: request.method });

      const errorResponse = buildErrorResponse(
        appError,
        corsHeaders,
        { version },
      );
      addStandardHeaders(errorResponse, ctx);
      return errorResponse;
    } finally {
      try {
        // Collect spans BEFORE clearing context
        const spans = getSpans();
        const totalMs = Math.round(performance.now() - ctx.startTime);
        if (spans.length > 0) {
          logger.info("Request spans", {
            handler: service,
            requestId: ctx.requestId,
            totalMs,
            spanCount: spans.length,
            spans: spans.map((s: Span) => ({
              op: s.operation,
              ms: s.durationMs,
              status: s.status,
            })),
          });
        }
        clearSpans();
        clearContext();
      } catch (cleanupErr) {
        logger.warn("Handler context cleanup warning", { error: cleanupErr });
      }
    }
  });

  return async (request: Request): Promise<Response> => {
    const response = await serviceHandler(asGetRequest(request));
    return request.method === "HEAD" ? withoutBody(response) : response;
  };
}
