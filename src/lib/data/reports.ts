/**
 * Reports Data Layer
 *
 * Cached data fetching functions for post reports.
 */

import { createCachedClient, createClient } from "@/lib/supabase/server";

// ============================================================================
// Types
// ============================================================================

export interface PostReport {
  id: string;
  post_id: number;
  reporter_id: string;
  reason: string;
  description: string | null;
  /**
   * DSA Art. 16(3) snapshot: was the reporter a trusted flagger when the
   * notice was filed? Trigger-stamped at insert (never client input), never
   * changes afterwards. Trusted notices queue ahead in the admin queue and
   * carry the 24h decision budget (backend migration 20261215130000).
   */
  reporter_trusted: boolean;
  ai_analysis: {
    summary: string;
    categories: string[];
    reasoning: string;
    suggestedAction: string;
    riskFactors: string[];
  } | null;
  ai_severity_score: number | null;
  ai_recommended_action: string | null;
  ai_confidence: number | null;
  status: "pending" | "ai_reviewed" | "under_review" | "resolved" | "dismissed";
  moderator_id: string | null;
  moderator_action: string | null;
  moderator_notes: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  // Joined data
  post?: {
    id: number;
    post_name: string;
    post_type: string;
    profile_id: string;
  };
  reporter?: {
    id: string;
    nickname: string;
    avatar_url: string;
  };
}

export interface ReportStats {
  total: number;
  pending: number;
  aiReviewed: number;
  resolved: number;
  highSeverity: number;
}

interface ReportStatusRow {
  status: string;
}

// ============================================================================
// Cached Data Functions
// ============================================================================

/**
 * Get pending reports for admin review (trusted-flagger notices first, then
 * AI severity, then newest).
 *
 * DSA Art. 16(3): notices from trusted flaggers queue ahead — reporter_trusted
 * is the trigger-stamped snapshot from backend migration 20261215130000, so
 * the ordering tier can never be spoofed by the reporter. Within each tier the
 * pre-existing severity/created_at ordering is unchanged.
 */
export async function getPendingReports(limit = 50): Promise<PostReport[]> {
  const supabase = createCachedClient();

  const { data, error } = await supabase
    .from("post_reports")
    .select(
      `
      *,
      post:posts(id, post_name, post_type, profile_id),
      reporter:profiles!post_reports_reporter_id_fkey(id, nickname, avatar_url)
    `,
    )
    .in("status", ["pending", "ai_reviewed", "under_review"])
    .order("reporter_trusted", { ascending: false })
    .order("ai_severity_score", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) throw new Error(error.message);
  return (data ?? []) as PostReport[];
}

/**
 * Get all reports with pagination
 */
export async function getReports(
  options: {
    status?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<PostReport[]> {
  const { status, limit = 50, offset = 0 } = options;

  const supabase = createCachedClient();

  let query = supabase
    .from("post_reports")
    .select(
      `
      *,
      post:posts(id, post_name, post_type, profile_id),
      reporter:profiles!post_reports_reporter_id_fkey(id, nickname, avatar_url)
    `,
    )
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (status) {
    query = query.eq("status", status);
  }

  const { data, error } = await query;

  if (error) throw new Error(error.message);
  return (data ?? []) as PostReport[];
}

/**
 * Get report statistics for admin dashboard
 */
export async function getReportStats(): Promise<ReportStats> {
  const supabase = createCachedClient();

  // Get counts by status
  const { data: statusCounts, error: statusError } = await supabase
    .from("post_reports")
    .select("status")
    .then(({ data, error }: { data: ReportStatusRow[] | null; error: { message: string } | null }) => {
      if (error) return { data: null, error };
      const counts = {
        total: data?.length || 0,
        pending: data?.filter((r) => r.status === "pending").length || 0,
        aiReviewed: data?.filter((r) => r.status === "ai_reviewed").length || 0,
        resolved: data?.filter((r) => r.status === "resolved").length || 0,
      };
      return { data: counts, error: null };
    });

  if (statusError) throw new Error(statusError.message);

  // Get high severity count (score >= 70)
  const { count: highSeverity, error: severityError } = await supabase
    .from("post_reports")
    .select("*", { count: "exact", head: true })
    .gte("ai_severity_score", 70)
    .in("status", ["pending", "ai_reviewed", "under_review"]);

  if (severityError) throw new Error(severityError.message);

  return {
    ...statusCounts!,
    highSeverity: highSeverity || 0,
  };
}

/**
 * Get reports for a specific post
 */
export async function getPostReports(postId: number): Promise<PostReport[]> {
  const supabase = createCachedClient();

  const { data, error } = await supabase
    .from("post_reports")
    .select(
      `
      *,
      reporter:profiles!post_reports_reporter_id_fkey(id, nickname, avatar_url)
    `,
    )
    .eq("post_id", postId)
    .order("created_at", { ascending: false });

  if (error) throw new Error(error.message);
  return (data ?? []) as PostReport[];
}

/**
 * Check if user has already reported a post
 */
export async function hasUserReportedPost(postId: number, userId: string): Promise<boolean> {
  const supabase = createCachedClient();

  const { data, error } = await supabase
    .from("post_reports")
    .select("id")
    .eq("post_id", postId)
    .eq("reporter_id", userId)
    .single();

  if (error && error.code !== "PGRST116") {
    throw new Error(error.message);
  }

  return !!data;
}

// ============================================================================
// Moderation SLA dashboard (t_4733b426; design: moderation-sla-dashboard-design.md)
//
// Metric: time-to-first-response on post_reports.
//   resolved: tfr = resolved_at - created_at (status resolved/dismissed)
//   open:     open_elapsed = now() - created_at (status pending/ai_reviewed/under_review)
//   breach:   elapsed strictly > threshold(reason) (design §3.1; §3.4 SQL is the
//             verifier's instrument — computeModerationSla mirrors it exactly).
// ============================================================================

/** SLA budgets in hours (decision D1, provisional — amend here, not in components). */
export const MODERATION_SLA_THRESHOLDS_HOURS: Readonly<Record<string, number>> = {
  safety_concern: 24,
};

/** Budget for every reason without an explicit entry. */
export const MODERATION_SLA_DEFAULT_THRESHOLD_HOURS = 72;

export function slaThresholdHours(reason: string): number {
  return MODERATION_SLA_THRESHOLDS_HOURS[reason] ?? MODERATION_SLA_DEFAULT_THRESHOLD_HOURS;
}

const SLA_OPEN_STATUSES = ["pending", "ai_reviewed", "under_review"];
const SLA_RESOLVED_STATUSES = ["resolved", "dismissed"];

export interface SlaOpenRow {
  id: string;
  post_id: number;
  reason: string;
  created_at: string;
}

export interface SlaResolvedRow {
  id: string;
  reason: string;
  created_at: string;
  resolved_at: string;
}

export interface SlaBreachRow {
  id: string;
  post_id: number;
  reason: string;
  elapsed_hours: number;
}

export interface SlaReasonRow {
  reason: string;
  count: number;
  breaches: number;
}

export interface ModerationSlaData {
  openCount: number;
  oldestOpenHours: number | null;
  /** Open reports strictly over budget, elapsed DESC (design §3.3 widget 2). */
  liveBreaches: SlaBreachRow[];
  /** Resolved/dismissed rows created in the last 30 days (§3.4 query 2 window). */
  resolved30d: number;
  tfrP50Hours: number | null;
  tfrP95Hours: number | null;
  historicalBreaches: number;
  /** historicalBreaches / resolved30d as percent; null when the window is empty. */
  breachRatePct: number | null;
  /** Per-reason decomposition of the 30d resolved window: sums to widgets 3's counts. */
  byReason: SlaReasonRow[];
}

function hoursBetween(fromIso: string, toMs: number): number {
  return (toMs - Date.parse(fromIso)) / 3_600_000;
}

/**
 * Postgres percentile_cont semantics (linear interpolation over ascending
 * values), matching the §3.4 measurement SQL.
 */
export function percentileCont(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0] ?? null;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return (sorted[lo] ?? 0) + (idx - lo) * ((sorted[hi] ?? 0) - (sorted[lo] ?? 0));
}

/** Round half away from zero to 1 decimal — Postgres numeric(10,1) cast semantics. */
export function roundTo1(value: number): number {
  const rounded = Math.round(Math.abs(value) * 10) / 10;
  return value < 0 ? -rounded : rounded;
}

export function computeModerationSla(
  openRows: SlaOpenRow[],
  resolvedRows: SlaResolvedRow[],
  nowMs: number,
): ModerationSlaData {
  const openElapsed = openRows.map((row) => ({
    ...row,
    elapsed_hours: hoursBetween(row.created_at, nowMs),
  }));
  const liveBreaches = openElapsed
    .filter((row) => row.elapsed_hours > slaThresholdHours(row.reason))
    .sort((a, b) => b.elapsed_hours - a.elapsed_hours);
  const oldestOpenHours = openElapsed.length > 0 ? Math.max(...openElapsed.map((row) => row.elapsed_hours)) : null;

  const tfrHours = resolvedRows.map((row) => hoursBetween(row.created_at, Date.parse(row.resolved_at)));
  const sortedTfr = [...tfrHours].sort((a, b) => a - b);
  const historicalBreaches = tfrHours.filter(
    (hours, i) => hours > slaThresholdHours(resolvedRows[i]?.reason ?? ""),
  ).length;

  const reasonMap = new Map<string, SlaReasonRow>();
  resolvedRows.forEach((row, i) => {
    const entry = reasonMap.get(row.reason) ?? { reason: row.reason, count: 0, breaches: 0 };
    entry.count += 1;
    if ((tfrHours[i] ?? 0) > slaThresholdHours(row.reason)) entry.breaches += 1;
    reasonMap.set(row.reason, entry);
  });
  const byReason = [...reasonMap.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

  return {
    openCount: openRows.length,
    oldestOpenHours,
    liveBreaches,
    resolved30d: resolvedRows.length,
    tfrP50Hours: percentileCont(sortedTfr, 0.5),
    tfrP95Hours: percentileCont(sortedTfr, 0.95),
    historicalBreaches,
    breachRatePct: resolvedRows.length > 0 ? (historicalBreaches / resolvedRows.length) * 100 : null,
    byReason,
  };
}

/** PostgREST caps a response at max-rows; page until a short batch (fail loud past the cap). */
const SLA_PAGE_SIZE = 1000;
const SLA_MAX_PAGES = 20;

async function fetchAllSlaRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 0; page < SLA_MAX_PAGES; page += 1) {
    const from = page * SLA_PAGE_SIZE;
    const { data, error } = await build(from, from + SLA_PAGE_SIZE - 1);
    if (error) throw new Error(`post_reports SLA query failed: ${error.message}`);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < SLA_PAGE_SIZE) return rows;
  }
  throw new Error("post_reports SLA query exceeded the page cap");
}

/**
 * Moderation SLA dashboard data.
 *
 * Uses the cookie-aware session client, NOT the anon createCachedClient() above:
 * the dashboard's gate is the existing post_reports RLS (is_admin() scope), and
 * RLS only scopes reads for a client carrying the caller's session — the anon
 * client returns zero rows to every role (the defect that orphaned
 * getPendingReports). Non-admins never reach the page (admin layout redirects)
 * and any direct read returns only RLS-filtered rows they own.
 *
 * Column selection is deliberately minimal (design §6 F3 / card acceptance #3):
 * no reporter columns, no description — never selected, so never rendered.
 */
export async function getModerationSlaData(): Promise<ModerationSlaData> {
  const supabase = await createClient();
  const nowMs = Date.now();
  const cutoff = new Date(nowMs - 30 * 24 * 3_600_000).toISOString();

  const openRows = await fetchAllSlaRows<SlaOpenRow>((from, to) =>
    supabase
      .from("post_reports")
      .select("id, post_id, reason, created_at")
      .in("status", SLA_OPEN_STATUSES)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );

  const resolvedRows = await fetchAllSlaRows<SlaResolvedRow>((from, to) =>
    supabase
      .from("post_reports")
      .select("id, reason, created_at, resolved_at")
      .in("status", SLA_RESOLVED_STATUSES)
      .not("resolved_at", "is", null)
      .gt("created_at", cutoff)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );

  return computeModerationSla(openRows, resolvedRows, nowMs);
}
