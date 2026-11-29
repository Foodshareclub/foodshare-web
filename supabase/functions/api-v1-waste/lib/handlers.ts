/**
 * api-v1-waste handlers: record, list and delete food-waste entries.
 *
 * Every response carries the penalty recomputed from the raw row at read
 * time (see lib/constants.ts) — never a stored static estimate.
 */

import { created, type HandlerContext, noContent, ok } from "../../_shared/api-handler.ts";
import { AuthenticationError, DatabaseError, NotFoundError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { CATEGORY_FACTORS, computeWasteImpact, type WasteCategory } from "./constants.ts";
import type { CreateWasteEntryBody, DeleteWasteQuery, ListWasteQuery } from "./schemas.ts";

interface WasteLogRow {
  id: string;
  food_name: string;
  category: string | null;
  weight_lbs: number | string;
  cost_usd: number | string | null;
  discard_date: string;
  reason: string | null;
  created_at: string;
}

function serializeRow(row: WasteLogRow) {
  const weight = Number(row.weight_lbs);
  const category = (row.category ?? "other") as WasteCategory;
  const impact = computeWasteImpact(category, weight);
  return {
    id: row.id,
    foodName: row.food_name,
    category: row.category,
    categoryLabel: CATEGORY_FACTORS[category]?.label ?? row.category,
    weight,
    cost: Number(row.cost_usd ?? 0),
    date: row.discard_date,
    reason: row.reason,
    co2ImpactLbs: impact.co2ImpactLbs,
    waterImpactGal: impact.waterImpactGal,
    createdAt: row.created_at,
  };
}

async function householdIdFromMetadata(ctx: HandlerContext): Promise<string | null> {
  // RLS enforces ownership (a household the user does not own cannot be
  // referenced by the insert), so reading the user's own metadata is safe.
  const { data: { user } } = await ctx.supabase.auth.getUser();
  const metadata = user?.user_metadata as Record<string, unknown> | undefined;
  const householdId = metadata?.household_id;
  return typeof householdId === "string" && householdId.length > 0 ? householdId : null;
}

export async function handleCreateWasteEntry(
  ctx: HandlerContext<CreateWasteEntryBody, Record<string, unknown>>,
): Promise<Response> {
  const { supabase, userId, body } = ctx;
  if (!userId) throw new AuthenticationError();

  const impact = computeWasteImpact(body.category, body.weight);
  const householdId = await householdIdFromMetadata(ctx);

  const { data, error } = await supabase
    .from("waste_logs")
    .insert({
      food_name: body.foodName,
      category: body.category,
      weight_lbs: body.weight,
      cost_usd: body.cost,
      discard_date: body.date,
      reason: body.reason,
      co2_impact_lbs: impact.co2ImpactLbs,
      water_impact_gal: impact.waterImpactGal,
      profile_id: userId,
      ...(householdId ? { household_id: householdId } : {}),
    })
    .select("*")
    .single();

  if (error || !data) {
    logger.error("Failed to record waste entry", { error: error?.message, userId });
    throw new DatabaseError("Unable to record waste entry");
  }

  logger.info("Waste entry recorded", { entryId: data.id, userId });
  return created({ entry: serializeRow(data as WasteLogRow) }, ctx);
}

export async function handleListWasteEntries(
  ctx: HandlerContext<unknown, ListWasteQuery>,
): Promise<Response> {
  const { supabase, userId, query } = ctx;
  if (!userId) throw new AuthenticationError();

  const { data, error } = await supabase
    .from("waste_logs")
    .select("*")
    .order("discard_date", { ascending: false })
    .limit(query.limit);

  if (error) {
    logger.error("Failed to list waste entries", { error: error.message, userId });
    throw new DatabaseError("Unable to list waste entries");
  }

  const entries = (data ?? []).map((row) => serializeRow(row as WasteLogRow));
  return ok({ entries, count: entries.length }, ctx);
}

export async function handleDeleteWasteEntry(
  ctx: HandlerContext<unknown, DeleteWasteQuery>,
): Promise<Response> {
  const { supabase, userId, query } = ctx;
  if (!userId) throw new AuthenticationError();

  const { data, error } = await supabase
    .from("waste_logs")
    .delete()
    .eq("id", query.id)
    .select("id");

  if (error) {
    logger.error("Failed to delete waste entry", { error: error.message, userId });
    throw new DatabaseError("Unable to delete waste entry");
  }
  if (!data || data.length === 0) {
    throw new NotFoundError("Waste entry", query.id);
  }

  logger.info("Waste entry deleted", { entryId: query.id, userId });
  return noContent(ctx);
}
