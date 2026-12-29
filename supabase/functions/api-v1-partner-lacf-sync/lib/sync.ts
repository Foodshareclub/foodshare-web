/**
 * Sync orchestration for the LACF partner fridge sync.
 *
 * GET only to their Airtable, through the shared read-only client. Every run
 * mirrors every field into private.airtable_fridge_records and calls
 * public.apply_partner_sync() in one transaction. Default is a dry run;
 * `?mode=live` posts the listings. Callable only with CRON_SECRET or the
 * service-role key.
 *
 * @module api-v1-partner-lacf-sync/lib/sync
 */

import { logger } from "../../_shared/logger.ts";
import {
  type FetchRecordsResult,
  fetchRecordsWithUsage,
  loadAirtableConfig,
} from "../../_shared/partner-sync/airtable.ts";
import { removePartnerPhoto } from "../../_shared/partner-sync/photo.ts";
import { inspectRecords } from "../../_shared/partner-sync/validate.ts";
import { requireServiceAuth } from "../../_shared/service-auth.ts";
import { getAdminClient } from "../../_shared/supabase.ts";
import { airtableFailureResponse } from "./airtable-failure.ts";
import { type Json, MAX_AIRTABLE_CALLS_PER_RUN, NETWORK } from "./constants.ts";
import { buildPartnerRows } from "./rows.ts";
import { syncPartnerPhotos } from "./photos.ts";

export async function handleSync(ctx: { request: Request }): Promise<Response> {
  requireServiceAuth(ctx.request);
  const live = new URL(ctx.request.url).searchParams.get("mode") === "live";

  const config = await loadAirtableConfig();
  let fetched: FetchRecordsResult;
  try {
    fetched = await fetchRecordsWithUsage(config, fetch, {
      maxCalls: MAX_AIRTABLE_CALLS_PER_RUN,
    });
  } catch (error) {
    const failure = airtableFailureResponse(error);
    if (failure) return failure;
    throw error;
  }
  const records = fetched.records;
  const apiCalls = fetched.apiCalls;
  if (records.length === 0) {
    return Response.json(
      { network: NETWORK, outcome: "refused_empty_source", api_calls: apiCalls },
      { status: 409 },
    );
  }

  // A renamed column or a changed status vocabulary must not silently hide
  // the network; refuse the run and keep the listings as they are.
  const shape = inspectRecords(records);
  if (shape.refused.length > 0) {
    return Response.json(
      {
        network: NETWORK,
        outcome: "refused_schema_drift",
        missing: shape.refused,
        api_calls: apiCalls,
      },
      { status: 409 },
    );
  }

  const admin = getAdminClient();
  const { rows, skipped } = buildPartnerRows(records);

  // Photos: resolve before the write, so the listing gets the re-hosted URL in
  // the same transaction. A dry run writes nothing, so it downloads nothing.
  const { photosUpdated, replaced } = await syncPartnerPhotos(admin, rows, live);

  // The arguments cross the PostgREST JSON boundary; serialize them the same way.
  const args = JSON.parse(
    JSON.stringify({
      p_network_key: NETWORK,
      p_records: records.map((record) => ({
        record_id: record.id,
        fields: record.fields,
      })),
      p_rows: rows,
      p_live: live,
    }),
  ) as {
    p_network_key: string;
    p_records: Json;
    p_rows: Json;
    p_live: boolean;
  };
  const { data, error } = await admin.rpc("apply_partner_sync", args);
  if (error) throw error;

  const result = (data ?? {}) as Record<string, unknown>;
  if (result.outcome === "locked") {
    return Response.json({ network: NETWORK, outcome: "locked", api_calls: apiCalls }, {
      status: 409,
    });
  }
  if (result.outcome === "refused_foreign_rows") {
    return Response.json({ ...result, api_calls: apiCalls }, { status: 409 });
  }

  // Only after the listing no longer points at them; shared cover objects are
  // never touched (the helper refuses any path outside partner-lacf/).
  if (live && result.outcome === "ok") {
    for (const url of replaced) {
      try {
        await removePartnerPhoto(admin, url);
      } catch (cleanupError) {
        logger.warn("Partner photo cleanup failed", {
          network: NETWORK,
          error: String(cleanupError).slice(0, 200),
        });
      }
    }
  }

  logger.info("Partner Airtable sync applied", {
    network: NETWORK,
    mode: live ? "live" : "dry_run",
    records: records.length,
    api_calls: apiCalls,
    outcome: result.outcome ?? null,
  });

  return Response.json({
    ...result,
    network: NETWORK,
    mode: live ? "live" : "dry_run",
    skipped,
    photos_updated: live ? photosUpdated : 0,
    warnings: shape.warnings,
    api_calls: apiCalls,
  });
}
