/**
 * Core geocoding logic, types, configuration, and provider integrations.
 *
 * Contains:
 * - Configuration constants
 * - Type definitions (geolocation, queue, schemas)
 * - IP geolocation: circuit breaker, IP validation, service
 * - Queue processing logic
 * - Response helpers
 *
 * @module api-v1-geocoding/lib/geocoding
 */

import { z } from "../../_shared/schemas/common.ts";
import { logger } from "../../_shared/logger.ts";
import { type Coordinates, geocodeAddress } from "../../_shared/geocoding.ts";
// Type-only: `processQueueItem` annotates its client parameter with the
// shared service-role client's return type.
import { type getSupabaseClient } from "../../_shared/supabase.ts";

// =============================================================================
// Configuration
// =============================================================================

export const VERSION = "1.3.1";
export const SERVICE = "api-v1-geocoding";

export const CONFIG = {
  apiDelay: 1000, // Nominatim rate limit
  defaultBatchSize: 10,
};

// =============================================================================
// IP Geolocation Configuration (registration notifications)
// =============================================================================

const DEFAULT_GEO_IP_BASE_URL = "https://ipwho.is";
const DEFAULT_GEO_IP_FALLBACK_URL = "https://ipapi.co/{ip}/json/";
const GEO_IP_DEFAULT_TIMEOUT_MS = 1200;

/**
 * Both providers must be HTTPS: the signup IP and the returned location are
 * personal data, and the previous free ip-api.com endpoint was HTTP only. A
 * deployment may point either provider at another HTTPS endpoint; an insecure
 * override is ignored rather than silently downgrading the connection.
 */
function validateHttpsTemplate(value: string, fallback: string): string {
  try {
    const url = new URL(value.replaceAll("{ip}", "203.0.113.1"));
    return url.protocol === "https:" ? value : fallback;
  } catch {
    return fallback;
  }
}

function providerEndpoint(template: string, ipAddress: string): string {
  if (template.includes("{ip}")) return template.replaceAll("{ip}", ipAddress);
  return `${template.replace(/\/$/, "")}/${ipAddress}`;
}

function resolveGeoIpProviders(): Array<{ urlTemplate: string; host: string }> {
  const primary = validateHttpsTemplate(
    Deno.env.get("SIGNUP_GEOLOCATION_BASE_URL")?.trim() || DEFAULT_GEO_IP_BASE_URL,
    DEFAULT_GEO_IP_BASE_URL,
  );
  const fallback = validateHttpsTemplate(
    Deno.env.get("SIGNUP_GEOLOCATION_FALLBACK_URL")?.trim() || DEFAULT_GEO_IP_FALLBACK_URL,
    DEFAULT_GEO_IP_FALLBACK_URL,
  );
  const templates = [primary];
  if (
    providerEndpoint(fallback, "{ip}") !== providerEndpoint(primary, "{ip}")
  ) {
    templates.push(fallback);
  }
  return templates.map((urlTemplate) => ({
    urlTemplate,
    host: new URL(urlTemplate.replaceAll("{ip}", "203.0.113.1")).host,
  }));
}

const GEO_IP_CONFIG = {
  timeoutMs: (() => {
    const raw = Deno.env.get("GEOLOCATE_TIMEOUT_MS") || String(GEO_IP_DEFAULT_TIMEOUT_MS);
    const ms = parseInt(raw, 10);
    return Number.isFinite(ms) && ms > 0 ? ms : GEO_IP_DEFAULT_TIMEOUT_MS;
  })(),
  providers: resolveGeoIpProviders(),
};

// =============================================================================
// IP Geolocation Types
// =============================================================================

export interface GeoLocation {
  latitude: number;
  longitude: number;
  city?: string;
  region?: string;
  country?: string;
  countryCode?: string;
}

interface GeoIpResponse {
  // ipwho.is
  success?: boolean;
  latitude?: number;
  longitude?: number;
  region?: string;
  country_code?: string;
  // ip-api.com / ipapi.co compatible shapes
  status?: string;
  lat?: number;
  lon?: number;
  regionName?: string;
  countryCode?: string;
  country_name?: string;
  error?: boolean;
  reason?: string;
  // Shared
  city?: string;
  country?: string;
  message?: string;
}

// =============================================================================
// IP Geolocation Circuit Breaker
// =============================================================================

interface IpApiCircuitBreakerState {
  failures: number;
  lastFailure: number;
  state: "closed" | "open" | "half-open";
}

export const ipApiCircuitBreaker: IpApiCircuitBreakerState = {
  failures: 0,
  lastFailure: 0,
  state: "closed",
};

const IP_API_CIRCUIT_FAILURE_THRESHOLD = 5;
const IP_API_CIRCUIT_RESET_TIMEOUT_MS = 30_000;

function isIpApiCircuitOpen(): boolean {
  if (ipApiCircuitBreaker.state === "open") {
    if (
      Date.now() - ipApiCircuitBreaker.lastFailure >
        IP_API_CIRCUIT_RESET_TIMEOUT_MS
    ) {
      ipApiCircuitBreaker.state = "half-open";
      return false;
    }
    return true;
  }
  return false;
}

function recordIpApiSuccess(): void {
  if (ipApiCircuitBreaker.state === "half-open") {
    ipApiCircuitBreaker.state = "closed";
    ipApiCircuitBreaker.failures = 0;
  }
}

function recordIpApiFailure(): void {
  ipApiCircuitBreaker.failures++;
  ipApiCircuitBreaker.lastFailure = Date.now();
  if (ipApiCircuitBreaker.failures >= IP_API_CIRCUIT_FAILURE_THRESHOLD) {
    ipApiCircuitBreaker.state = "open";
  }
}

// =============================================================================
// IP Geolocation: IP Validation
// =============================================================================

function isPrivateIP(ipAddress: string): boolean {
  // Only accept literal IPv4/IPv6 address forms — reject anything else
  // (hostnames, path fragments, URL parts) so untrusted notification metadata
  // can never be interpolated into the outbound request path.
  const isIPv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(ipAddress);
  const isIPv6 = /^[\da-fA-F:]+$/.test(ipAddress) && ipAddress.includes(":");
  if (!isIPv4 && !isIPv6) {
    return true;
  }

  return (
    ipAddress === "127.0.0.1" ||
    ipAddress === "::1" ||
    ipAddress === "localhost" ||
    ipAddress.startsWith("192.168.") ||
    ipAddress.startsWith("10.") ||
    ipAddress.startsWith("172.16.") ||
    ipAddress.startsWith("172.17.") ||
    ipAddress.startsWith("172.18.") ||
    ipAddress.startsWith("172.19.") ||
    ipAddress.startsWith("172.20.") ||
    ipAddress.startsWith("172.21.") ||
    ipAddress.startsWith("172.22.") ||
    ipAddress.startsWith("172.23.") ||
    ipAddress.startsWith("172.24.") ||
    ipAddress.startsWith("172.25.") ||
    ipAddress.startsWith("172.26.") ||
    ipAddress.startsWith("172.27.") ||
    ipAddress.startsWith("172.28.") ||
    ipAddress.startsWith("172.29.") ||
    ipAddress.startsWith("172.30.") ||
    ipAddress.startsWith("172.31.") ||
    ipAddress.startsWith("169.254.") ||
    ipAddress.startsWith("100.64.") ||
    ipAddress.startsWith("0.") ||
    ipAddress.startsWith("fe80:") ||
    ipAddress.startsWith("fc00:") ||
    ipAddress.startsWith("fd00:") ||
    ipAddress.startsWith("::ffff:127.") ||
    ipAddress.startsWith("::ffff:10.") ||
    ipAddress.startsWith("::ffff:192.168.")
  );
}

// =============================================================================
// IP Geolocation: Service
// =============================================================================

function parseGeoIpResponse(data: GeoIpResponse): GeoLocation | null {
  const latitude = typeof data.latitude === "number" ? data.latitude : data.lat;
  const longitude = typeof data.longitude === "number" ? data.longitude : data.lon;
  const failed = data.success === false || data.status === "fail" ||
    data.error === true;

  // Zero is a valid coordinate (the equator and the prime meridian), so the
  // check is for a finite number, not for a truthy one.
  if (
    failed || typeof latitude !== "number" || typeof longitude !== "number" ||
    !Number.isFinite(latitude) || !Number.isFinite(longitude)
  ) {
    return null;
  }

  return {
    latitude,
    longitude,
    city: data.city,
    region: data.region ?? data.regionName,
    country: data.country ?? data.country_name,
    countryCode: data.country_code ?? data.countryCode,
  };
}

export async function getLocationFromIP(
  ipAddress: string,
  requestId: string,
): Promise<GeoLocation | null> {
  if (!ipAddress || isPrivateIP(ipAddress)) {
    logger.info("Geolocation skip", {
      requestId,
      reason: isPrivateIP(ipAddress) ? "private_ip" : "no_ip",
    });
    return null;
  }

  if (isIpApiCircuitOpen()) {
    logger.warn("Geolocation circuit breaker open, skipping lookup", {
      requestId,
    });
    return null;
  }

  const startedAt = Date.now();

  // Try each HTTPS provider once. The per-attempt timeout leaves room for the
  // fallback inside the notification handler's 2.5 s lookup budget.
  for (const provider of GEO_IP_CONFIG.providers) {
    const attemptStart = Date.now();
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = new DOMException("Aborted", "AbortError");
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(timeoutError);
      }, GEO_IP_CONFIG.timeoutMs);
    });
    try {
      // Race both the request and the body read against the same timeout, so
      // a provider that stalls after sending headers cannot defeat failover.
      const response = await Promise.race([
        fetch(providerEndpoint(provider.urlTemplate, ipAddress), {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);

      if (!response.ok) {
        logger.warn("Geolocation provider HTTP error", {
          requestId,
          provider: provider.host,
          status: response.status,
          durationMs: Date.now() - attemptStart,
        });
        continue;
      }

      const data: GeoIpResponse = await Promise.race([
        response.json() as Promise<GeoIpResponse>,
        timeoutPromise,
      ]);
      const location = parseGeoIpResponse(data);
      if (!location) {
        logger.info("Geolocation: location not found", {
          requestId,
          provider: provider.host,
          providerStatus: data.status ?? data.success ?? data.error,
          message: data.message ?? data.reason,
          durationMs: Date.now() - attemptStart,
        });
        continue;
      }

      recordIpApiSuccess();
      logger.info("Geolocation success", {
        requestId,
        provider: provider.host,
        country: location.countryCode,
        durationMs: Date.now() - startedAt,
      });
      return location;
    } catch (error) {
      const isTimeout = error instanceof DOMException &&
        error.name === "AbortError";
      logger.error("Geolocation error", {
        requestId,
        provider: provider.host,
        error: isTimeout ? "timeout" : String(error),
        durationMs: Date.now() - attemptStart,
      });
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }

  // One failure for the whole lookup keeps the breaker focused on whether the
  // geolocation capability is available, not on one provider's outage.
  recordIpApiFailure();
  return null;
}

// =============================================================================
// Response Helpers
// =============================================================================

export function jsonResponse(
  data: unknown,
  corsHeaders: Record<string, string>,
  status = 200,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function errorResponse(
  error: string,
  corsHeaders: Record<string, string>,
  status = 400,
  requestId?: string,
): Response {
  return jsonResponse(
    { success: false, error, requestId },
    corsHeaders,
    status,
  );
}

// =============================================================================
// Request Schemas
// =============================================================================

// Safely coerce string coordinates to numbers without z.coerce.number() which
// silently turns null -> 0 and "" -> 0. Accepts numbers, numeric strings, null, undefined.
const optionalCoordinate = z.preprocess(
  (val) => {
    if (val === undefined) return undefined;
    if (val === null || val === "") return null;
    if (typeof val === "number") return val;
    if (typeof val === "string") {
      const num = Number(val);
      return isNaN(num) ? val : num;
    }
    return val; // non-number/non-string types fall through for z.number() to reject
  },
  z.number().optional().nullable(),
);

const addressSchema = z.object({
  profile_id: z.string(),
  generated_full_address: z.string().optional(),
  lat: optionalCoordinate,
  long: optionalCoordinate,
});

export const updateAddressSchema = z.object({
  address: addressSchema,
});

export const singlePostSchema = z.object({
  id: z.number(),
  post_address: z.string(),
});

export const batchPostSchema = z.object({
  batch_size: z.number().optional(),
});

export const cleanupSchema = z.object({
  days_old: z.number().optional(),
});

export const geocodeOnlySchema = z.object({
  address: z.string(),
});

// =============================================================================
// Delay Helper
// =============================================================================

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// =============================================================================
// Address Update Result Type
// =============================================================================

export interface AddressUpdateResult {
  profile_id: string;
  status: "updated" | "unchanged" | "not_found" | "error";
  address?: string;
  message?: string;
  error?: string;
  oldCoordinates?: { lat: number; long: number };
  newCoordinates?: { lat: number; long: number };
}

// =============================================================================
// Post Queue Types
// =============================================================================

export interface QueueItem {
  id: number;
  post_id: number;
  post_address: string;
  retry_count: number;
}

export interface ProcessResult {
  queue_id: number;
  post_id: number;
  success: boolean;
  reason?: string;
  coordinates?: Coordinates;
}

export interface QueueStats {
  pending: number;
  processing: number;
  failed_retryable: number;
  failed_permanent: number;
  completed_today: number;
}

// =============================================================================
// Queue Item Processing
// =============================================================================

export async function processQueueItem(
  supabase: ReturnType<typeof getSupabaseClient>,
  queueItem: QueueItem,
): Promise<ProcessResult> {
  logger.info("Processing queue item", {
    queueId: queueItem.id,
    postId: queueItem.post_id,
    attempt: queueItem.retry_count + 1,
  });

  try {
    const { error: markError } = await supabase.rpc("mark_geocode_processing", {
      queue_id: queueItem.id,
    });

    if (markError) throw markError;

    const coordinates = await geocodeAddress(queueItem.post_address);

    if (!coordinates) {
      await supabase.rpc("mark_geocode_failed", {
        queue_id: queueItem.id,
        error_msg: "No coordinates found for address",
      });

      return {
        queue_id: queueItem.id,
        post_id: queueItem.post_id,
        success: false,
        reason: "No coordinates found",
      };
    }

    const { error: updateError } = await supabase
      .from("posts")
      .update({
        location: `SRID=4326;POINT(${coordinates.longitude} ${coordinates.latitude})`,
      })
      .eq("id", queueItem.post_id);

    if (updateError) {
      await supabase.rpc("mark_geocode_failed", {
        queue_id: queueItem.id,
        error_msg: `Database update failed: ${updateError.message}`,
      });

      return {
        queue_id: queueItem.id,
        post_id: queueItem.post_id,
        success: false,
        reason: `Database error: ${updateError.message}`,
      };
    }

    await supabase.rpc("mark_geocode_completed", { queue_id: queueItem.id });

    return {
      queue_id: queueItem.id,
      post_id: queueItem.post_id,
      success: true,
      coordinates,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    logger.error("Error processing queue item", {
      queueId: queueItem.id,
      error: errorMessage,
    });

    try {
      await supabase.rpc("mark_geocode_failed", {
        queue_id: queueItem.id,
        error_msg: errorMessage,
      });
    } catch {
      // Ignore marking failure
    }

    return {
      queue_id: queueItem.id,
      post_id: queueItem.post_id,
      success: false,
      reason: errorMessage,
    };
  }
}

// Re-export Coordinates type from shared geocoding
export type { Coordinates } from "../../_shared/geocoding.ts";
