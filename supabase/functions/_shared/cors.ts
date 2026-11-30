/**
 * CORS Configuration
 *
 * Provides secure CORS handling with:
 * - Origin validation for web apps
 * - Mobile app origin handling (Capacitor, native WebViews)
 * - Null origin support for native mobile apps
 * - Consistent headers across all functions
 *
 * Primary exports:
 * - `getCorsHeaders(request, additionalOrigins?)` -- origin-validated CORS for web + mobile
 * - `handleCorsPreflight(request, additionalOrigins?)` -- OPTIONS handler
 *
 * Utility exports:
 * - `isMobileOrigin(request)` -- check if request is from mobile app
 * - `isOriginAllowed(request)` -- validate origin against allowlist
 */

/**
 * Default allowed origins for web production
 */
export const DEFAULT_ALLOWED_ORIGINS = [
  "https://foodshare.app",
  "https://www.foodshare.app",
  `https://${Deno.env.get("SITE_DOMAIN") || "foodshare.club"}`,
  `https://www.${Deno.env.get("SITE_DOMAIN") || "foodshare.club"}`,
  "http://localhost:3000", // React dev
  "http://localhost:5173", // Vite dev
  "http://localhost:8000", // Alternative dev
];

/**
 * Mobile app origins
 * These are used by hybrid frameworks and native WebViews
 */
export const MOBILE_ORIGINS = [
  "capacitor://localhost", // Capacitor iOS/Android
  "ionic://localhost", // Ionic apps
  "http://localhost", // iOS WKWebView
  "file://", // Android WebView (exact match)
  "app://localhost", // Custom app scheme
];

/**
 * Request headers the browser may send on a cross-origin API call.
 */
export const CORS_ALLOWED_HEADERS =
  "authorization, x-client-info, apikey, content-type, x-correlation-id, x-request-id, x-client-platform, x-app-version";

/**
 * Methods the API layer serves. HEAD is a safelisted method and is answered by
 * every GET route; PATCH is supported by the handler but no route declares it
 * yet, so it is not advertised until one does.
 */
export const CORS_ALLOWED_METHODS = "GET, POST, PUT, DELETE, OPTIONS";

/**
 * Response headers a cross-origin caller may read.
 *
 * The Fetch standard hides every non-safelisted response header from browser
 * JavaScript unless it is named here. `ETag` is the one with real cost: without
 * it the web app cannot read the validator and therefore can never send
 * `If-None-Match`, so conditional revalidation stays unreachable for the
 * browser even though the API supports it. The versioning and deprecation
 * headers are part of the same client contract.
 *
 * Both the originless (native) and web branches use this single list so the
 * two policies cannot drift.
 */
export const CORS_EXPOSED_HEADERS = [
  "x-request-id",
  "x-correlation-id",
  "x-response-time",
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "etag",
  "x-api-version",
  "deprecation",
  "sunset",
  "x-deprecation-warning",
  "link",
].join(", ");

// =============================================================================
// CORS Header Cache (memoized by origin + additionalOrigins)
// =============================================================================

const corsCache = new Map<string, Record<string, string>>();
const MAX_CORS_CACHE_SIZE = 50;

// =============================================================================
// Primary API
// =============================================================================

/**
 * Get CORS headers with origin validation for web + mobile clients.
 * Results are memoized by origin to avoid recomputation (~0.5-1ms per request).
 *
 * Handles:
 * - Standard web origins (validated against allowlist)
 * - Mobile origins (capacitor://, ionic://, file://)
 * - Null origins (native iOS apps)
 *
 * @param request - The incoming request
 * @param additionalOrigins - Extra origins to allow beyond defaults
 */
export function getCorsHeaders(
  request: Request,
  additionalOrigins: string[] = [],
): Record<string, string> {
  const origin = request.headers.get("origin") || "null";
  const cacheKey = `${origin}:${additionalOrigins.join(",")}`;

  const cached = corsCache.get(cacheKey);
  if (cached) return cached;

  const result = computeCorsHeaders(origin, additionalOrigins);

  // Evict oldest if cache is full
  if (corsCache.size >= MAX_CORS_CACHE_SIZE) {
    const firstKey = corsCache.keys().next().value;
    if (firstKey) corsCache.delete(firstKey);
  }
  corsCache.set(cacheKey, result);

  return result;
}

function computeCorsHeaders(
  origin: string,
  additionalOrigins: string[],
): Record<string, string> {
  const allAllowed = [
    ...DEFAULT_ALLOWED_ORIGINS,
    ...MOBILE_ORIGINS,
    ...additionalOrigins,
  ];

  // Handle null origin (native mobile apps send this)
  if (origin === "null") {
    return {
      "Access-Control-Allow-Origin": DEFAULT_ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Headers": CORS_ALLOWED_HEADERS,
      "Access-Control-Allow-Methods": CORS_ALLOWED_METHODS,
      "Access-Control-Max-Age": "3600",
      "Access-Control-Expose-Headers": CORS_EXPOSED_HEADERS,
    };
  }

  // SECURITY: Use exact matching for all origins to prevent bypasses
  let allowedOrigin = allAllowed.find((allowed) => origin === allowed);

  if (!allowedOrigin) {
    allowedOrigin = DEFAULT_ALLOWED_ORIGINS[0];
  }

  // Bleeding edge: never send credentials for file:// (invalid, R30)
  const isFileOrigin = allowedOrigin === "file://";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": CORS_ALLOWED_HEADERS,
    "Access-Control-Allow-Methods": CORS_ALLOWED_METHODS,
    ...(isFileOrigin ? {} : { "Access-Control-Allow-Credentials": "true" }),
    "Access-Control-Max-Age": "3600",
    "Access-Control-Expose-Headers": CORS_EXPOSED_HEADERS,
  };
}

/**
 * Handle OPTIONS preflight request (web + mobile aware)
 */
export function handleCorsPreflight(
  request: Request,
  additionalOrigins?: string[],
): Response {
  return new Response(null, {
    headers: getCorsHeaders(request, additionalOrigins),
    status: 204,
  });
}

// =============================================================================
// Utility
// =============================================================================

/**
 * Check if the request origin is from a mobile app
 * SECURITY: Uses exact matching for all mobile schemes to prevent hostname manipulation
 */
export function isMobileOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");

  if (!origin || origin === "null") {
    return true;
  }

  return MOBILE_ORIGINS.some((mobileOrigin) => origin === mobileOrigin);
}

/**
 * Validate that the origin is allowed
 * Returns true if origin is in the allowed list or is a mobile origin
 */
export function isOriginAllowed(
  request: Request,
  allowedOrigins: string[] = DEFAULT_ALLOWED_ORIGINS,
  allowMobile: boolean = true,
): boolean {
  const origin = request.headers.get("origin");

  if (!origin || origin === "null") {
    return allowMobile;
  }

  if (allowedOrigins.includes(origin)) {
    return true;
  }

  if (allowMobile) {
    return MOBILE_ORIGINS.some((mobileOrigin) => origin === mobileOrigin);
  }

  return false;
}
