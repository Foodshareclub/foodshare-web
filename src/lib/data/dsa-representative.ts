/**
 * DSA Art. 13 legal-representative reads (t_69212efa).
 *
 * Server-only: uses the service-role client because the tables are
 * service-role-only (RLS on, no anon/authenticated grants). The public
 * /contact block renders ONLY when a `published` row exists; any error
 * (missing env, table not yet migrated, query failure) fails closed to
 * "no block" — never a placeholder, never leaked data.
 */

import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

export interface DsaRepresentative {
  id: string;
  rep_name: string;
  rep_type: "legal" | "natural";
  postal_address: string;
  email: string;
  phone: string;
  member_state: string;
  mandate_signed_at: string;
  mandate_document_ref: string;
  status: "draft" | "notified" | "published" | "withdrawn";
  notified_dsc_at: string | null;
  notification_evidence_ref: string | null;
  published_at: string | null;
  withdrawn_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export async function getPublishedRepresentative(): Promise<DsaRepresentative | null> {
  try {
    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from("dsa_legal_representative")
      .select("*")
      .eq("status", "published")
      .order("published_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return data as DsaRepresentative;
  } catch {
    return null;
  }
}

export async function listRepresentatives(): Promise<DsaRepresentative[]> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("dsa_legal_representative")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error || !data) return [];
  return data as DsaRepresentative[];
}
