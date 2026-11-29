/**
 * api-v1-waste — food-waste logging API.
 *
 * Records discarded food items and computes the real-time CO2 & water
 * footprint penalty server-side (never a client-side static estimate).
 *
 * Routes:
 *   POST   /api-v1-waste          → record a discarded item (201)
 *   GET    /api-v1-waste          → list the caller's entries (RLS-scoped)
 *   DELETE /api-v1-waste?id=<uuid> → delete an entry (204)
 *
 * Headers:
 *   Authorization: Bearer <supabase access token>
 *
 * @module api-v1-waste
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import {
  createWasteEntrySchema,
  deleteWasteQuerySchema,
  listWasteQuerySchema,
} from "./lib/schemas.ts";
import {
  handleCreateWasteEntry,
  handleDeleteWasteEntry,
  handleListWasteEntries,
} from "./lib/handlers.ts";

const VERSION = "1.0.0";

Deno.serve(createAPIHandler({
  service: "api-v1-waste",
  version: VERSION,
  requireAuth: true,
  csrf: true,
  rateLimit: {
    limit: 120,
    windowMs: 60000,
    keyBy: "user",
  },
  routes: {
    POST: {
      schema: createWasteEntrySchema,
      handler: handleCreateWasteEntry,
    },
    GET: {
      querySchema: listWasteQuerySchema,
      handler: handleListWasteEntries,
    },
    DELETE: {
      querySchema: deleteWasteQuerySchema,
      handler: handleDeleteWasteEntry,
    },
  },
}));
