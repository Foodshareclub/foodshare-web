/**
 * Partner-row mapping for the LACF sync: project Airtable records onto posts
 * rows, skipping nameless records.
 *
 * @module api-v1-partner-lacf-sync/lib/rows
 */

import { logger } from "../../_shared/logger.ts";
import type { AirtableRecord } from "../../_shared/partner-sync/airtable.ts";
import { parseOpeningHours } from "../../_shared/partner-sync/hours.ts";
import { mapRecord, type PartnerRow } from "../../_shared/partner-sync/mapper.ts";
import { NETWORK, NETWORK_TIMEZONE } from "./constants.ts";

/**
 * Maps every record onto a posts row. A record without a name is skipped and
 * counted; the warning names the skip count so a silent shrink is visible.
 */
export function buildPartnerRows(records: AirtableRecord[]): {
  rows: PartnerRow[];
  skipped: number;
} {
  const rows: PartnerRow[] = [];
  let skipped = 0;
  for (const record of records) {
    const row = mapRecord(record);
    if (row) {
      row.opening_hours = parseOpeningHours(row.available_hours);
      row.timezone = NETWORK_TIMEZONE;
      rows.push(row);
    } else skipped += 1;
  }
  if (skipped > 0) {
    logger.warn("Partner records without a name were skipped", {
      network: NETWORK,
      skipped,
    });
  }
  return { rows, skipped };
}
