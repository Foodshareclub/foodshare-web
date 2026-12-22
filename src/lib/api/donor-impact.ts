/**
 * Donor impact API client — `api-v1-donor-impact` edge function.
 *
 * The per-donor impact summary (meals rescued, CO2e avoided, food saved) is
 * computed server-side from the caller's arranged shares (claims) with the
 * canonical per-item convention pinned in the backend's
 * `_shared/donor-impact.ts`. This client only fetches and types the result;
 * every response carries the methodology block (formula, assumptions,
 * caveats, notMedicalClaim) so the display can render them verbatim.
 */

import { supabase } from "@/lib/supabase/client";

export interface DonorImpactMethodology {
  version: string;
  basis: string;
  formulas: {
    mealsRescued: string;
    co2eKg: string;
    foodSavedKg: string;
  };
  assumptions: string[];
  caveats: string[];
  notMedicalClaim: true;
}

export interface DonorImpactResponse {
  service: string;
  version: string;
  generatedAt: string;
  totals: {
    sharesArranged: number;
    mealsRescued: number;
    co2eKg: number;
    foodSavedKg: number;
  };
  methodology: DonorImpactMethodology;
}

/**
 * Fetch the caller's own donor impact summary. Returns null on any failure —
 * the card is an enhancement, and an absent card beats a wrong one.
 */
export async function fetchDonorImpact(): Promise<DonorImpactResponse | null> {
  try {
    const { data, error } = await supabase.functions.invoke("api-v1-donor-impact", {
      method: "GET",
    });
    if (error || !data || typeof data !== "object") return null;
    const payload = data as { success?: boolean; data?: DonorImpactResponse };
    if (!payload.success || !payload.data?.totals) return null;
    return payload.data;
  } catch {
    return null;
  }
}
