/**
 * Route handler functions for the Geocoding API.
 *
 * Contains handlers for:
 * - Signup location (IP geolocation webhook)
 * - Address geocoding (profile coordinate update)
 * - Post geocoding (single, batch, stats, cleanup)
 * - Geocode-only (no DB update)
 *
 * @module api-v1-geocoding/lib/handlers
 */

import { logger } from "../../_shared/logger.ts";
import { geocodeAddress, getCacheStats } from "../../_shared/geocoding.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { parseRoute } from "../../_shared/routing.ts";
import { AppError } from "../../_shared/errors.ts";
import { requireServiceAuth } from "../../_shared/service-auth.ts";

import {
  type AddressUpdateResult,
  batchPostSchema,
  cleanupSchema,
  CONFIG,
  delay,
  errorResponse,
  geocodeOnlySchema,
  getLocationFromIP,
  ipApiCircuitBreaker,
  jsonResponse,
  processQueueItem,
  type ProcessResult,
  type QueueItem,
  type QueueStats,
  SERVICE,
  SIGNUP_LOCATION_CONFIG,
  singlePostSchema,
  updateAddressSchema,
  verifySignupWebhook,
  VERSION,
} from "./geocoding.ts";

// =============================================================================
// Signup Location: Handler
// =============================================================================

async function handleSignupLocation(
  req: Request,
  corsHeaders: Record<string, string>,
  requestId: string,
): Promise<Response> {
  const startTime = Date.now();

  // Health sub-check for GET
  if (req.method === "GET") {
    return new Response(
      JSON.stringify({
        status: "healthy",
        feature: "signup-location",
        enabled: SIGNUP_LOCATION_CONFIG.enabled,
        hookSecretConfigured: !!SIGNUP_LOCATION_CONFIG.hookSecret,
        circuitBreaker: ipApiCircuitBreaker.state,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }

  logger.info("Signup location hook invoked", { requestId });

  if (!SIGNUP_LOCATION_CONFIG.enabled) {
    logger.info("Signup location hook disabled", { requestId });
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const rawPayload = await req.text();
    const headers = Object.fromEntries(req.headers);

    const verification = verifySignupWebhook(rawPayload, headers, requestId);

    if (!verification.success) {
      if (!verification.shouldAllowSignup) {
        logger.error("Signup blocked by webhook verification", {
          requestId,
          error: verification.error,
          durationMs: Date.now() - startTime,
        });
        return new Response(
          JSON.stringify(
            {
              error: { message: "Webhook verification failed", http_code: 401 },
            },
          ),
          {
            status: 401,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }

      logger.info(
        "Signup allowed despite verification failure (graceful degradation)",
        {
          requestId,
          durationMs: Date.now() - startTime,
        },
      );
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const event = verification.payload!;
    const ipAddress = event.metadata?.ip_address;

    if (!ipAddress) {
      logger.info("Signup location: no IP address in hook payload", {
        requestId,
        durationMs: Date.now() - startTime,
      });
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const location = await getLocationFromIP(ipAddress, requestId);

    if (location) {
      const responseData = {
        user_metadata: {
          signup_location: {
            latitude: location.latitude,
            longitude: location.longitude,
            city: location.city,
            region: location.region,
            country: location.country,
            country_code: location.countryCode,
            source: "ip_geolocation",
            captured_at: new Date().toISOString(),
          },
        },
      };

      logger.info("Signup location captured", {
        requestId,
        country: location.countryCode,
        durationMs: Date.now() - startTime,
      });

      return new Response(JSON.stringify(responseData), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    logger.info("Signup location: no location found, allowing signup", {
      requestId,
      durationMs: Date.now() - startTime,
    });
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    // CRITICAL: Never block signup on unexpected errors
    logger.error("Signup location hook error — allowing signup", {
      requestId,
      error: String(error),
      durationMs: Date.now() - startTime,
    });
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}

// =============================================================================
// Address Handler (Profile Geocoding)
// =============================================================================

async function handleAddressUpdate(
  body: unknown,
  corsHeaders: Record<string, string>,
  requestId: string,
): Promise<Response> {
  const parsed = updateAddressSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(parsed.error.message, corsHeaders, 400, requestId);
  }

  const { address } = parsed.data;
  const supabase = getSupabaseClient();

  logger.info("Updating address coordinates", {
    profileId: address.profile_id.substring(0, 8),
    requestId,
  });

  if (!address.generated_full_address) {
    const result: AddressUpdateResult = {
      profile_id: address.profile_id,
      status: "error",
      message: "No generated_full_address available",
    };
    return jsonResponse(result, corsHeaders);
  }

  const coordinates = await geocodeAddress(address.generated_full_address);

  if (!coordinates) {
    const result: AddressUpdateResult = {
      profile_id: address.profile_id,
      status: "not_found",
      address: address.generated_full_address,
      message: "Nominatim could not find coordinates for this address",
    };
    return jsonResponse(result, corsHeaders);
  }

  const { latitude: lat, longitude: lon } = coordinates;

  // Check if coordinates have changed
  if (lat === address.lat && lon === address.long) {
    const result: AddressUpdateResult = {
      profile_id: address.profile_id,
      status: "unchanged",
      address: address.generated_full_address,
      newCoordinates: { lat, long: lon },
    };
    return jsonResponse(result, corsHeaders);
  }

  // Update the coordinates
  const { error: updateError } = await supabase
    .from("address")
    .update({ lat, long: lon })
    .eq("profile_id", address.profile_id);

  if (updateError) {
    logger.error("Failed to update coordinates", {
      error: updateError.message,
    });
    const result: AddressUpdateResult = {
      profile_id: address.profile_id,
      status: "error",
      error: updateError.message,
    };
    return jsonResponse(result, corsHeaders);
  }

  logger.info("Coordinates updated successfully", {
    profileId: address.profile_id.substring(0, 8),
    lat,
    lon,
  });

  const result: AddressUpdateResult = {
    profile_id: address.profile_id,
    status: "updated",
    address: address.generated_full_address,
    oldCoordinates: address.lat != null && address.long != null
      ? { lat: address.lat, long: address.long }
      : undefined,
    newCoordinates: { lat, long: lon },
  };

  return jsonResponse(result, corsHeaders);
}

// =============================================================================
// Post Queue Processing
// =============================================================================

async function handlePostBatch(
  body: unknown,
  corsHeaders: Record<string, string>,
  requestId: string,
): Promise<Response> {
  const parsed = batchPostSchema.safeParse(body || {});
  const batchSize = parsed.success
    ? parsed.data.batch_size || CONFIG.defaultBatchSize
    : CONFIG.defaultBatchSize;

  const supabase = getSupabaseClient();

  logger.info("Starting batch processing", { batchSize, requestId });

  const { data: queueItems, error: fetchError } = await supabase.rpc(
    "get_pending_geocode_queue",
    { batch_size: batchSize },
  );

  if (fetchError) {
    return errorResponse(
      `Failed to fetch queue: ${fetchError.message}`,
      corsHeaders,
      500,
      requestId,
    );
  }

  if (!queueItems || queueItems.length === 0) {
    return jsonResponse({
      message: "No items to process",
      processed: 0,
      successful: 0,
      failed: 0,
      results: [],
    }, corsHeaders);
  }

  // The queue RPC is not in the local catalog, so its rows arrive untyped.
  // This is the single trust boundary for the batch: `processQueueItem`
  // validates the address and the DB rejects bad ids before anything
  // external happens.
  const items = queueItems as unknown as QueueItem[];

  const results: ProcessResult[] = [];
  let successful = 0;
  let failed = 0;

  for (const item of items) {
    try {
      const result = await processQueueItem(supabase, item);
      results.push(result);
      if (result.success) successful++;
      else failed++;
      await delay(CONFIG.apiDelay);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      results.push({
        queue_id: item.id,
        post_id: item.post_id,
        success: false,
        reason: errorMessage,
      });
      failed++;
      await delay(CONFIG.apiDelay);
    }
  }

  return jsonResponse({
    message: `Processed ${queueItems.length} items: ${successful} successful, ${failed} failed`,
    processed: queueItems.length,
    successful,
    failed,
    results,
  }, corsHeaders);
}

async function handleSinglePost(
  body: unknown,
  corsHeaders: Record<string, string>,
  requestId: string,
): Promise<Response> {
  const parsed = singlePostSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(parsed.error.message, corsHeaders, 400, requestId);
  }

  const { id, post_address } = parsed.data;
  const supabase = getSupabaseClient();

  if (!post_address.trim()) {
    return jsonResponse({
      post_id: id,
      success: false,
      reason: "No address provided",
    }, corsHeaders);
  }

  const coordinates = await geocodeAddress(post_address);

  if (!coordinates) {
    return jsonResponse({
      post_id: id,
      success: false,
      reason: "No coordinates found",
    }, corsHeaders);
  }

  const { error } = await supabase
    .from("posts")
    .update({
      location: `SRID=4326;POINT(${coordinates.longitude} ${coordinates.latitude})`,
    })
    .eq("id", id);

  if (error) {
    return errorResponse(error.message, corsHeaders, 500, requestId);
  }

  return jsonResponse({
    post_id: id,
    success: true,
    coordinates,
  }, corsHeaders);
}

async function handlePostStats(
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const supabase = getSupabaseClient();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Counting in PostgreSQL transfers one number per status instead of every
  // row in the queue. The failed rows are the only ones whose retry accounting
  // has to be compared in JS, and only their two integer columns are read.
  const countByStatus = (status: string) =>
    supabase
      .from("location_update_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", status);

  const [pending, processing, failed, completedToday] = await Promise.all([
    countByStatus("pending"),
    countByStatus("processing"),
    supabase
      .from("location_update_queue")
      .select("retry_count,max_retries")
      .eq("status", "failed"),
    supabase
      .from("location_update_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", "completed")
      .gte("completed_at", today.toISOString()),
  ]);

  const firstError = pending.error ?? processing.error ?? failed.error ??
    completedToday.error;
  if (firstError) {
    return errorResponse(firstError.message, corsHeaders, 500);
  }

  let failedRetryable = 0;
  let failedPermanent = 0;
  for (const item of failed.data || []) {
    // Both columns are nullable in the generated row type: a failed row with
    // no retry accounting yet is retryable, one that reached its ceiling (or
    // has no ceiling on record) is permanent.
    if ((item.retry_count ?? 0) < (item.max_retries ?? 0)) {
      failedRetryable++;
    } else {
      failedPermanent++;
    }
  }

  const stats: QueueStats = {
    pending: pending.count ?? 0,
    processing: processing.count ?? 0,
    failed_retryable: failedRetryable,
    failed_permanent: failedPermanent,
    completed_today: completedToday.count ?? 0,
  };

  return jsonResponse({ message: "Queue statistics", stats }, corsHeaders);
}

async function handlePostCleanup(
  body: unknown,
  corsHeaders: Record<string, string>,
  requestId: string,
): Promise<Response> {
  const parsed = cleanupSchema.safeParse(body || {});
  const daysOld = parsed.success ? parsed.data.days_old || 30 : 30;

  const supabase = getSupabaseClient();

  const { data, error } = await supabase.rpc("cleanup_old_geocode_queue", {
    days_old: daysOld,
  });

  if (error) {
    return errorResponse(error.message, corsHeaders, 500, requestId);
  }

  return jsonResponse({
    message: `Cleaned up ${data || 0} old queue entries`,
    deleted: data || 0,
  }, corsHeaders);
}

async function handleGeocodeOnly(
  body: unknown,
  corsHeaders: Record<string, string>,
  requestId: string,
): Promise<Response> {
  const parsed = geocodeOnlySchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(parsed.error.message, corsHeaders, 400, requestId);
  }

  const coordinates = await geocodeAddress(parsed.data.address);

  if (!coordinates) {
    return jsonResponse({
      success: false,
      address: parsed.data.address,
      message: "No coordinates found for this address",
    }, corsHeaders);
  }

  return jsonResponse({
    success: true,
    address: parsed.data.address,
    coordinates,
  }, corsHeaders);
}

// =============================================================================
// Route Handlers (exported for index.ts)
// =============================================================================

export async function handleGet(ctx: HandlerContext): Promise<Response> {
  const route = parseRoute(
    new URL(ctx.request.url),
    ctx.request.method,
    SERVICE,
  );
  const corsHeaders = ctx.corsHeaders;
  const requestId = ctx.ctx.requestId;

  // Health check
  if (route.resource === "health" || route.resource === "") {
    return ok({
      status: "healthy",
      version: VERSION,
      service: SERVICE,
      timestamp: new Date().toISOString(),
      endpoints: [
        "address",
        "post",
        "post/batch",
        "post/stats",
        "post/cleanup",
        "geocode",
        "signup-location",
      ],
      cacheStats: getCacheStats(),
      signupLocation: {
        enabled: SIGNUP_LOCATION_CONFIG.enabled,
        hookSecretConfigured: !!SIGNUP_LOCATION_CONFIG.hookSecret,
        circuitBreaker: ipApiCircuitBreaker.state,
      },
    }, ctx);
  }

  // Signup location health sub-check (GET)
  if (route.resource === "signup-location") {
    return handleSignupLocation(ctx.request, corsHeaders, requestId);
  }

  // Post stats (GET) -- internal queue operations data.
  if (route.resource === "post" && route.subPath === "stats") {
    requireServiceAuth(ctx.request);
    return handlePostStats(corsHeaders);
  }

  throw new AppError("Not found", "NOT_FOUND", 404);
}

export async function handlePost(ctx: HandlerContext): Promise<Response> {
  const route = parseRoute(
    new URL(ctx.request.url),
    ctx.request.method,
    SERVICE,
  );
  const corsHeaders = ctx.corsHeaders;
  const requestId = ctx.ctx.requestId;

  // Signup location webhook (Before User Created hook)
  // Must be before body parsing since the webhook reads raw text
  if (route.resource === "signup-location") {
    return handleSignupLocation(ctx.request, corsHeaders, requestId);
  }

  // Parse body for remaining POST routes (body already parsed by createAPIHandler)
  const body = ctx.body;

  // The mutating routes are service operations: a cron job or an internal
  // worker calls them with CRON_SECRET or the service-role key. The gate sits
  // on each route below, not before dispatch, so an unknown path keeps its 404
  // and a future public route cannot become service-only by accident.

  // Address geocoding (profile)
  if (route.resource === "address") {
    requireServiceAuth(ctx.request);
    return handleAddressUpdate(body, corsHeaders, requestId);
  }

  // Post geocoding routes
  if (route.resource === "post") {
    requireServiceAuth(ctx.request);
    if (route.subPath === "batch") {
      return handlePostBatch(body, corsHeaders, requestId);
    }
    if (route.subPath === "cleanup") {
      return handlePostCleanup(body, corsHeaders, requestId);
    }
    if (!route.subPath) {
      return handleSinglePost(body, corsHeaders, requestId);
    }
  }

  // Geocode only (no DB update, but it spends a provider request)
  if (route.resource === "geocode") {
    requireServiceAuth(ctx.request);
    return handleGeocodeOnly(body, corsHeaders, requestId);
  }

  throw new AppError("Not found", "NOT_FOUND", 404);
}
