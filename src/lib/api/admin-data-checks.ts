/**
 * Admin Data-Quality API Client (t_fcf78b66)
 *
 * Read-only surface over the api-v1-admin `data-checks` route: per-rule-kind
 * violation counts (24h/7d), the bounded recent-violations list, and the
 * ledger-derived sweep stats. The endpoint enforces the admin role itself
 * (authenticateAdmin); this client only carries the caller's session.
 */

import type { ActionResult } from "@/lib/errors";
import { apiGet } from "./client";

// =============================================================================
// Types
// =============================================================================

export interface DataCheckKindCounts {
  null_rate: number;
  unique_key: number;
  fk_integrity: number;
  total: number;
}

export interface DataCheckViolation {
  id: number;
  check_name: string;
  rule_kind: string;
  table_name: string;
  row_id: string;
  detail: Record<string, unknown> | null;
  write_path: string | null;
  detected_at: string;
  alerted_at: string | null;
}

export interface DataChecksResponse {
  counts: {
    last24h: DataCheckKindCounts;
    last7d: DataCheckKindCounts;
  };
  recent: DataCheckViolation[];
  sweep: {
    totalRecorded: number;
    lastViolationAt: string | null;
  };
}

// =============================================================================
// API Functions
// =============================================================================

const ENDPOINT = "api-v1-admin/data-checks";

/**
 * Data-quality dashboard payload (counts + recent violations + sweep stats).
 */
export async function getDataChecksAPI(): Promise<ActionResult<DataChecksResponse>> {
  return apiGet<DataChecksResponse>(ENDPOINT);
}
