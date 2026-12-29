/**
 * Shared constants and boundary types for the LACF partner sync.
 *
 * @module api-v1-partner-lacf-sync/lib/constants
 */

import type { StoredPartnerPhoto } from "../../_shared/partner-sync/photo.ts";

/** JSON value, as PostgREST receives the RPC arguments. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export const NETWORK = "lacf";
export const VERSION = "1.2.0";
// Airtable Free includes 1,000 API calls per workspace per month, and the
// base record cap is 1,000, so a full page-through is at most 10 calls. The
// schedule is twice daily (60 runs/month): 60 x 10 = 600 calls worst case,
// leaving 400 for retries and deliberate manual runs. The cap here includes
// retries, so one run cannot borrow from the next run's allowance.
export const MAX_AIRTABLE_CALLS_PER_RUN = 10;
export const SYSTEM_OWNER = "00000000-0000-0000-0000-000000000001";
// Every LACF record is in Los Angeles County; the zone is stored per listing so
// the browser evaluates the schedule in the listing's zone, not the viewer's.
export const NETWORK_TIMEZONE = "America/Los_Angeles";

export interface ExistingPost {
  id: number;
  profile_id: string;
  fridge_id: string | null;
  images: string[] | null;
  metadata: {
    lacf?: { photo?: StoredPartnerPhoto };
    cover?: Record<string, unknown>;
  } | null;
}
