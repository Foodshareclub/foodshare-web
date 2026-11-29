/**
 * Household footprint route handlers.
 *
 * GET / — real-time CO2 & water footprint for the caller's household.
 *
 * The household is resolved server-side from the `households` row the caller
 * owns (`created_by = auth.uid()`). The `household_id` JWT claim is user-
 * writable metadata and is never trusted for scoping — see the RLS audit
 * (`__tests__/rls-audit.test.ts`). The query runs against the user-scoped
 * client, so RLS applies and a caller can never see another household's rows.
 *
 * The footprint is computed live on every request from `waste_logs` — no cache,
 * no materialised view — using the same per-category CO2/water penalty model as
 * the food-waste logging. A caller with no household row gets a zeroed
 * footprint (not a 404): an empty household is a valid state, and the surface
 * should render zeros, not an error.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { DatabaseError, ValidationError } from "../../_shared/errors.ts";
import { computeHouseholdFootprint } from "../../_shared/household-footprint.ts";
import { logger } from "../../_shared/logger.ts";

const VERSION = "1.0.0";

interface HouseholdRow {
  id: string;
  name: string | null;
}

interface WasteLogRow {
  id: string;
  food_name: string;
  category: string | null;
  weight_lbs: number;
  cost_usd: number | null;
  discard_date: string;
  reason: string | null;
}

export async function handleGet(ctx: HandlerContext): Promise<Response> {
  const { supabase, userId } = ctx;

  if (!userId) {
    throw new ValidationError("Authentication required");
  }

  // Resolve the caller's household server-side. A user with more than one
  // household takes the oldest — the one that created them.
  const { data: households, error: householdError } = await supabase
    .from("households")
    .select("id, name")
    .eq("created_by", userId)
    .order("created_at", { ascending: true })
    .limit(1);

  if (householdError) {
    logger.error("household-footprint: household lookup failed", { error: householdError });
    throw new DatabaseError("Unable to resolve household");
  }

  const household = (households?.[0] as HouseholdRow | undefined) ?? null;

  if (!household) {
    return ok(
      {
        service: "api-v1-household-footprint",
        version: VERSION,
        household: null,
        generatedAt: new Date().toISOString(),
        totals: {
          entryCount: 0,
          weightLbs: 0,
          costUsd: 0,
          co2Lbs: 0,
          waterGal: 0,
        },
        byCategory: [],
        daily: [],
      },
      ctx,
    );
  }

  const { data: logs, error: logsError } = await supabase
    .from("waste_logs")
    .select("id, food_name, category, weight_lbs, cost_usd, discard_date, reason")
    .eq("household_id", household.id)
    .order("discard_date", { ascending: false });

  if (logsError) {
    logger.error("household-footprint: waste_logs query failed", { error: logsError });
    throw new DatabaseError("Unable to read waste logs");
  }

  const entries = ((logs ?? []) as WasteLogRow[]).map((row) => ({
    category: row.category,
    weightLbs: Number(row.weight_lbs ?? 0),
    costUsd: row.cost_usd != null ? Number(row.cost_usd) : null,
    discardDate: row.discard_date,
  }));

  const footprint = computeHouseholdFootprint(entries);

  return ok(
    {
      service: "api-v1-household-footprint",
      version: VERSION,
      household: { id: household.id, name: household.name },
      generatedAt: new Date().toISOString(),
      ...footprint,
    },
    ctx,
  );
}
