/**
 * Partner fridge sync - LA Community Fridges (network key `lacf`).
 *
 * GET only to their Airtable, through the shared read-only client. Every run
 * mirrors every field into private.airtable_fridge_records and calls
 * public.apply_partner_sync() in one transaction. Default is a dry run;
 * `?mode=live` posts the listings. Callable only with CRON_SECRET or the
 * service-role key.
 *
 * Their Airtable is the source of truth, photos included. A record's photo is
 * downloaded and re-hosted in the listings bucket under the owner's
 * `partner-lacf/` namespace before the write; a record with no photo clears
 * ours. A failed download keeps the current photo for a later run rather than
 * turning a CDN error into an empty listing.
 *
 * @module api-v1-partner-lacf-sync
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import { VERSION } from "./lib/constants.ts";
import { handleSync } from "./lib/sync.ts";

Deno.serve(
  createAPIHandler({
    service: "api-v1-partner-lacf-sync",
    version: VERSION,
    requireAuth: false, // service credential enforced in the handler
    csrf: false,
    rateLimit: { limit: 6, windowMs: 60_000, keyBy: "ip" },
    routes: { GET: { handler: handleSync } },
  }),
);
