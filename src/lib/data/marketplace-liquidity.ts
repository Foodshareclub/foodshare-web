/**
 * Marketplace liquidity — server-side data fetch.
 *
 * `public.get_marketplace_liquidity_weekly` is service_role-only (migration
 * 20270115000000), so this must run with the admin client, never a browser
 * client. Failures surface as an explicit error result — never as empty
 * rows — so the dashboard can say "could not load" instead of implying zero.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_LIQUIDITY_LIMIT, parseLiquidityRows, type LiquidityRow } from "@/lib/marketplace-liquidity";

export type LiquidityFetchResult =
  { status: "ok"; rows: LiquidityRow[]; referenceDate: string } | { status: "error"; message: string };

export async function getMarketplaceLiquidityWeekly(limit = DEFAULT_LIQUIDITY_LIMIT): Promise<LiquidityFetchResult> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("get_marketplace_liquidity_weekly", {
      p_axis: null,
      p_limit: limit,
    });
    if (error) {
      return {
        status: "error",
        message: `Liquidity query failed (${error.message}).`,
      };
    }
    return {
      status: "ok",
      rows: parseLiquidityRows(data),
      referenceDate: new Date().toISOString(),
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Liquidity query failed.",
    };
  }
}
