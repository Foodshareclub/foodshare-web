/**
 * Foodlytics client-side queries and Edge Function adapters.
 * Reads the canonical PostgreSQL table `us_foodwaste_categories` and calls
 * the canonical backend Edge Function (`api-v1-ai/chat`).
 *
 * Household food-waste logging is not here: it is owned by the `api-v1-waste`
 * edge function (which computes CO2 & water impact server-side, in real time),
 * and the household logging UI was removed from this page.
 */

import { supabase } from "@/lib/supabase/client";
import type { UsFoodwasteCategory } from "@/types/database.types";

export type UsCategoryRow = Pick<
  UsFoodwasteCategory,
  | "id"
  | "category"
  | "waste_tonnes"
  | "waste_pct"
  | "cost_usd_billions"
  | "co2_impact_million_tonnes"
  | "source"
  | "last_updated_at"
>;

export async function fetchUsFoodCategories(): Promise<UsCategoryRow[]> {
  const { data, error } = await supabase
    .from("us_foodwaste_categories")
    .select(
      "id, category, waste_tonnes, waste_pct, cost_usd_billions, co2_impact_million_tonnes, source, last_updated_at",
    )
    .order("waste_tonnes", { ascending: false });

  if (error) {
    console.warn("Unable to load US categories macro stats:", error.message);
    return [];
  }

  return (data ?? []) as UsCategoryRow[];
}

export function extractAiReply(data: unknown): string | null {
  if (typeof data === "string" && data.trim()) return data;
  if (!data || typeof data !== "object") return null;

  const record = data as Record<string, unknown>;
  const payload = (record.data && typeof record.data === "object" ? record.data : record) as Record<string, unknown>;
  const choices = payload.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as { message?: { content?: unknown } } | undefined;
    if (typeof first?.message?.content === "string" && first.message.content.trim()) {
      return first.message.content;
    }
  }
  if (typeof payload.reply === "string" && payload.reply.trim()) {
    return payload.reply;
  }
  return null;
}

export async function invokeAiAdvisory(
  query: string,
  systemPrompt: string,
): Promise<{ reply: string | null; error: Error | null }> {
  const { data, error } = await supabase.functions.invoke("api-v1-ai/chat", {
    body: {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: query },
      ],
      temperature: 0.4,
      maxTokens: 700,
    },
  });

  if (error) {
    return { reply: null, error: new Error(error.message) };
  }

  return { reply: extractAiReply(data), error: null };
}
