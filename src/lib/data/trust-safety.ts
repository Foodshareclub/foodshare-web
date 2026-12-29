/**
 * Trust & Safety Data Layer — community-health dashboard (t_d85fafea).
 *
 * Server-only reads of the frozen T&S snapshot layer through the public
 * service_role PostgREST wrappers (backend migration 20270108000000; the v2
 * T&S block lands via 20270109000000). The `metrics` schema is not
 * PostgREST-exposed on the serving host, so the admin slice reads the
 * FROZEN snapshot rows through these wrappers on the service-role client —
 * never client-side anon (wrapper grants are service_role-only; anon/auth
 * calls are contract-tested to be refused).
 *
 * Honesty rules are law (20261216040000:19-32 + the v2 migration header):
 *   - NULL is not zero: an empty denominator yields NULL and renders as "—";
 *   - mixed versions: rows recorded before the v2 migration carry v1 metrics;
 *     missing v2 blocks render "—" with the coverage note — never recompute,
 *     never zero, never fabricate;
 *   - trend consumers restate the snapshot's coverage notes.
 *
 * The pure derivation helpers below are the slice's testable surface: the
 * SQL formulas are contract-tested backend-side; this layer maps snapshot
 * JSON to display values without altering them.
 */

import { requireAdmin } from "@/lib/data/admin-check";
import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createAdminClient } from "@/lib/supabase/admin";

// ============================================================================
// Snapshot shapes (mirror the landed migrations byte-for-byte in field names)
// ============================================================================

/** metrics.compute_community_health() output — schema_version 1 fields plus
 * the OPTIONAL schema_version-2 T&S blocks (absent on rows recorded before
 * 20270109000000; mixed-version rows are a hard requirement, not an edge). */
export interface CommunityHealthMetrics {
  readonly schema_version: number;
  readonly volume: {
    readonly posts_created: number;
    readonly forum_posts_created: number;
    readonly listing_reports_received: number;
    readonly forum_reports_received: number;
  };
  readonly rates_per_1k_posts: {
    readonly listing_reports_per_1k_posts: number | null;
    readonly forum_reports_per_1k_forum_posts: number | null;
    readonly note: string;
  };
  readonly moderation_latency_hours: {
    readonly listing_notice_median_hours: number | null;
    readonly listing_notice_p90_hours: number | null;
    readonly listing_notices_resolved: number;
    readonly listing_notices_unresolved: number;
    readonly forum_notice_median_hours: number | null;
    readonly forum_notice_p90_hours: number | null;
    readonly forum_notices_resolved: number;
    readonly forum_notices_unresolved: number;
    readonly appeal_decision_median_hours: number | null;
    readonly appeal_decision_p90_hours: number | null;
    readonly appeals_decided: number;
    readonly note: string;
  };
  readonly appeals: {
    readonly received: number;
    readonly upheld: number;
    readonly rejected: number;
    readonly closed: number;
    readonly pending_now: number;
    readonly reversal_rate: number | null;
    readonly note: string;
  };
  readonly coverage: {
    readonly posts_first_record: string | null;
    readonly forum_first_record: string | null;
    readonly post_reports_first_record: string | null;
    readonly forum_reports_first_record: string | null;
    readonly moderation_actions_first_record: string | null;
    readonly appeals_first_record: string | null;
    readonly note: string;
  };
  // ── v2 T&S block (t_c1bdfd7c) — optional: v1 rows lack these keys ──
  readonly enforcement?: {
    readonly listing_enforcement_rate: number | null;
    readonly forum_enforcement_rate: number | null;
    readonly listing_enforced: number;
    readonly listing_notices: number;
    readonly forum_enforced: number;
    readonly forum_notices: number;
    readonly note: string;
  };
  readonly first_response?: {
    readonly listing_first_action_median_hours: number | null;
    readonly listing_first_action_p90_hours: number | null;
    readonly listing_first_action_count: number;
    readonly forum_first_response_median_hours: number | null;
    readonly forum_first_response_p90_hours: number | null;
    readonly forum_first_response_count: number;
    readonly note: string;
  };
  readonly repeat_offenders?: {
    readonly forum_repeat_offender_rate: number | null;
    readonly forum_offenders_total: number;
    readonly forum_repeat_offenders: number;
    readonly note: string;
  };
}

/** One row of public.get_community_health_weekly(p_limit) — DESC order. */
export interface CommunityHealthWeeklyRow {
  readonly period_start: string;
  readonly period_end: string;
  readonly metrics: CommunityHealthMetrics;
  readonly generated_at: string;
}

/** metrics.compute_transparency_report() output (fields the slice renders). */
export interface TransparencyMetrics {
  readonly schema_version: number;
  readonly notices: {
    readonly listings_received: number;
    readonly forum_received: number;
    readonly total_received: number;
  };
  readonly content_actions: {
    readonly listings_hidden: number;
    readonly listings_removed: number;
    readonly warnings_sent: number;
    readonly forum_posts_removed: number;
    readonly forum_comments_removed: number;
    readonly forum_posts_locked: number;
  };
  readonly suspensions: {
    readonly users_banned: number;
    readonly forum_users_banned: number;
    readonly forum_users_muted: number;
    readonly art24_cause_breakdown: null;
    readonly note: string;
  };
  readonly complaints: {
    readonly appeals_received: number;
    readonly decisions_upheld: number;
    readonly decisions_rejected: number;
    readonly decisions_closed: number;
    readonly pending_at_generation: number;
  };
  readonly time_to_action: {
    readonly notice_median_hours: number | null;
    readonly appeal_median_hours: number | null;
  };
  readonly authority_orders: {
    readonly recorded_channel: boolean;
    readonly information_orders: number | null;
    readonly injunctions: number | null;
    readonly note: string;
  };
}

/** One row of public.get_latest_transparency_snapshot() (or null). */
export interface TransparencySnapshotRow {
  readonly period_start: string;
  readonly period_end: string;
  readonly metrics: TransparencyMetrics;
  readonly generated_at: string;
}

// ============================================================================
// Pure display helpers — NULL is never zero (tested per metric)
// ============================================================================

export const NULL_DISPLAY = "—";
export const UNRECORDED_DISPLAY = "unrecorded";

/** Latest-week staleness threshold: the weekly recorder runs `45 4 * * 1`. */
export const STALE_AFTER_DAYS = 10;

/** Weeks-back selector options (default 12 = wrapper p_limit default). */
export const WEEKS_BACK_OPTIONS = [4, 8, 12, 26] as const;
export const DEFAULT_WEEKS_BACK = 12;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "2026-12-21T00:00:00+00:00" → "Dec 21" (timezone-safe: date part only). */
export function formatPeriodLabel(periodStart: string): string {
  const datePart = periodStart.slice(0, 10);
  const [year, month, day] = datePart.split("-");
  const monthIndex = Number.parseInt(month ?? "", 10) - 1;
  if (!year || Number.isNaN(monthIndex) || monthIndex < 0 || monthIndex > 11 || !day) {
    return datePart;
  }
  return `${MONTHS[monthIndex]} ${Number.parseInt(day, 10)}`;
}

/** Rate stored as a 0-1 fraction (ROUND(...,4)); NULL/undefined → "—". */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NULL_DISPLAY;
  return `${(value * 100).toFixed(1)}%`;
}

/** Hours percentile (ROUND(...,2)); NULL/undefined → "—". */
export function formatHours(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NULL_DISPLAY;
  return `${value}h`;
}

/** Reports per 1k posts (ROUND(...,2)); NULL/undefined → "—". */
export function formatPer1k(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NULL_DISPLAY;
  return `${value}`;
}

/** Honest count — counts are never NULL; a zero count is a real zero. */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NULL_DISPLAY;
  return `${value}`;
}

/** Unrecorded-vs-zero honesty for the transparency panel's null fields. */
export function formatUnrecorded(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return UNRECORDED_DISPLAY;
  return `${value}`;
}

/** Stale rule: latest generated_at older than STALE_AFTER_DAYS → badge. */
export function isStaleWeek(latestGeneratedAt: string | null, nowMs: number): boolean {
  if (!latestGeneratedAt) return true;
  const then = Date.parse(latestGeneratedAt);
  if (Number.isNaN(then)) return true;
  return nowMs - then > STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

/** Current calendar quarter window [start, now) — quarter-to-date reads. */
export function currentQuarterWindow(now: Date): { start: string; end: string } {
  const quarterStartMonth = Math.floor(now.getUTCMonth() / 3) * 3; // 0,3,6,9
  const start = new Date(Date.UTC(now.getUTCFullYear(), quarterStartMonth, 1));
  return { start: start.toISOString(), end: now.toISOString() };
}

/** True when a v1-era row (no v2 T&S blocks) — renders "—" + coverage note. */
export function hasV2Blocks(metrics: CommunityHealthMetrics): boolean {
  return (
    metrics.enforcement !== undefined && metrics.first_response !== undefined && metrics.repeat_offenders !== undefined
  );
}

/** Coverage note for a v2 block chart; v1-only ranges point at the gap. */
export function v2CoverageNote(blockNote: string | undefined, v2Partial: boolean): string {
  const base = blockNote ?? "Coverage note unavailable for this range.";
  return v2Partial ? `${base} Weeks recorded before schema_version 2 render as gaps — never recomputed.` : base;
}

// ============================================================================
// View-model types (serializable; the client dashboard renders these as-is)
// ============================================================================

export type SurfaceTag = "listing" | "forum" | "all";

export interface KpiTile {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly sublabel?: string;
}

export interface SeriesPoint {
  readonly period: string;
  readonly value: number | null;
}

export interface ChartSeries {
  readonly id: string;
  readonly label: string;
  readonly surface: SurfaceTag;
  readonly dashed?: boolean;
  readonly points: readonly SeriesPoint[];
}

export type ChartYKind = "percent" | "hours" | "per1k" | "count";

export interface ChartSpec {
  readonly id: string;
  readonly title: string;
  /** Restated coverage note (snapshot rule 20261216040000:190). */
  readonly note: string;
  readonly isV2: boolean;
  /** Some weeks in range predate schema_version 2 (mixed-version range). */
  readonly v2Partial: boolean;
  readonly yKind: ChartYKind;
  readonly series: readonly ChartSeries[];
}

export interface TransparencySummary {
  readonly periodLabel: string;
  readonly generatedAt: string | null;
  readonly noticesTotal: string;
  readonly noticesListing: string;
  readonly noticesForum: string;
  readonly listingsHidden: string;
  readonly listingsRemoved: string;
  readonly warningsSent: string;
  readonly forumPostsRemoved: string;
  readonly forumCommentsRemoved: string;
  readonly forumPostsLocked: string;
  readonly usersBanned: string;
  readonly forumUsersBanned: string;
  readonly forumUsersMuted: string;
  readonly art24Cause: string;
  readonly authorityOrders: string;
  readonly appealsReceived: string;
  readonly appealsUpheld: string;
  readonly appealsRejected: string;
  readonly appealsClosed: string;
  readonly noticeMedianHours: string;
  readonly appealMedianHours: string;
}

export interface CommunityHealthViewModel {
  readonly empty: boolean;
  readonly stale: boolean;
  readonly latestPeriodStart: string | null;
  readonly latestGeneratedAt: string | null;
  readonly kpis: readonly KpiTile[];
  readonly charts: readonly ChartSpec[];
  /** Latest-week upheld/rejected/closed counts (chart 6 companion strip). */
  readonly appealsLatestCounts: { readonly upheld: number; readonly rejected: number; readonly closed: number } | null;
  readonly transparency: TransparencySummary | null;
  readonly transparencyQtd: TransparencySummary | null;
  readonly error: string | null;
}

export interface ViewModelInput {
  readonly weekly: ServerActionResult<readonly CommunityHealthWeeklyRow[]>;
  readonly snapshot: ServerActionResult<TransparencySnapshotRow | null>;
  readonly qtd: ServerActionResult<TransparencyMetrics | null>;
  readonly nowMs: number;
}

// ============================================================================
// Pure view-model builders
// ============================================================================

function periodsOf(rows: readonly CommunityHealthWeeklyRow[]): string[] {
  // Wrapper returns DESC; charts read chronologically.
  return [...rows].reverse().map((row) => formatPeriodLabel(row.period_start));
}

function seriesFrom(
  id: string,
  label: string,
  surface: SurfaceTag,
  rows: readonly CommunityHealthWeeklyRow[],
  pick: (metrics: CommunityHealthMetrics) => number | null | undefined,
  dashed?: boolean,
): ChartSeries {
  const periods = periodsOf(rows);
  const asc = [...rows].reverse();
  return {
    id,
    label,
    surface,
    ...(dashed ? { dashed: true } : {}),
    points: asc.map((row, i) => ({ period: periods[i] ?? "", value: pick(row.metrics) ?? null })),
  };
}

function buildKpiTiles(latest: CommunityHealthWeeklyRow): KpiTile[] {
  const m = latest.metrics;
  const total = m.volume.listing_reports_received + m.volume.forum_reports_received;
  return [
    {
      id: "reports-received",
      label: "Reports received (latest week)",
      value: formatCount(total),
      sublabel: `listing ${formatCount(m.volume.listing_reports_received)} · forum ${formatCount(m.volume.forum_reports_received)}`,
    },
    {
      id: "listing-rate-per-1k",
      label: "Listing reports / 1k posts",
      value: formatPer1k(m.rates_per_1k_posts.listing_reports_per_1k_posts),
    },
    {
      id: "listing-resolution-latency",
      label: "Listing median resolution",
      value: formatHours(m.moderation_latency_hours.listing_notice_median_hours),
    },
    {
      id: "appeal-reversal-rate",
      label: "Appeal reversal rate",
      value: formatPercent(m.appeals.reversal_rate),
    },
    {
      id: "appeal-decision-median",
      label: "Appeal decision median",
      value: formatHours(m.moderation_latency_hours.appeal_decision_median_hours),
    },
  ];
}

function buildCharts(rows: readonly CommunityHealthWeeklyRow[]): ChartSpec[] {
  const v2Partial = (block: "enforcement" | "first_response" | "repeat_offenders") =>
    rows.some((row) => row.metrics[block] === undefined);
  const noteOf = (
    pick: (m: CommunityHealthMetrics) => string | undefined,
    block?: "enforcement" | "first_response" | "repeat_offenders",
  ) => {
    const latest = rows[0]?.metrics;
    const note = latest ? pick(latest) : undefined;
    return block && v2Partial(block)
      ? v2CoverageNote(note, true)
      : (note ?? "Coverage note unavailable for this range.");
  };

  return [
    {
      id: "reports-received",
      title: "Reports received per surface",
      note: "Count of notices filed per surface in the window; honest zeros — an empty surface is 0, not missing.",
      isV2: false,
      v2Partial: false,
      yKind: "count",
      series: [
        seriesFrom("listing", "Listing", "listing", rows, (m) => m.volume.listing_reports_received),
        seriesFrom("forum", "Forum", "forum", rows, (m) => m.volume.forum_reports_received),
      ],
    },
    {
      id: "rate-per-1k",
      title: "Reports per 1k posts per surface",
      note: noteOf((m) => m.rates_per_1k_posts.note),
      isV2: false,
      v2Partial: false,
      yKind: "per1k",
      series: [
        seriesFrom("listing", "Listing", "listing", rows, (m) => m.rates_per_1k_posts.listing_reports_per_1k_posts),
        seriesFrom("forum", "Forum", "forum", rows, (m) => m.rates_per_1k_posts.forum_reports_per_1k_forum_posts),
      ],
    },
    {
      id: "resolution-latency",
      title: "Resolution latency (median solid, p90 dashed)",
      note: noteOf((m) => m.moderation_latency_hours.note),
      isV2: false,
      v2Partial: false,
      yKind: "hours",
      series: [
        seriesFrom(
          "listing-median",
          "Listing median",
          "listing",
          rows,
          (m) => m.moderation_latency_hours.listing_notice_median_hours,
        ),
        seriesFrom(
          "forum-median",
          "Forum median",
          "forum",
          rows,
          (m) => m.moderation_latency_hours.forum_notice_median_hours,
        ),
        seriesFrom(
          "listing-p90",
          "Listing p90",
          "listing",
          rows,
          (m) => m.moderation_latency_hours.listing_notice_p90_hours,
          true,
        ),
        seriesFrom(
          "forum-p90",
          "Forum p90",
          "forum",
          rows,
          (m) => m.moderation_latency_hours.forum_notice_p90_hours,
          true,
        ),
      ],
    },
    {
      id: "enforcement-rate",
      title: "Enforcement action rate % per surface",
      note: noteOf((m) => m.enforcement?.note, "enforcement"),
      isV2: true,
      v2Partial: v2Partial("enforcement"),
      yKind: "percent",
      series: [
        seriesFrom("listing", "Listing", "listing", rows, (m) => m.enforcement?.listing_enforcement_rate),
        seriesFrom("forum", "Forum", "forum", rows, (m) => m.enforcement?.forum_enforcement_rate),
      ],
    },
    {
      id: "first-response",
      title: "Time-to-first-response median (hours)",
      note: noteOf((m) => m.first_response?.note, "first_response"),
      isV2: true,
      v2Partial: v2Partial("first_response"),
      yKind: "hours",
      series: [
        seriesFrom(
          "listing",
          "Listing (lower bound)",
          "listing",
          rows,
          (m) => m.first_response?.listing_first_action_median_hours,
        ),
        seriesFrom("forum", "Forum", "forum", rows, (m) => m.first_response?.forum_first_response_median_hours),
      ],
    },
    {
      id: "appeal-reversal",
      title: "Appeal reversal rate %",
      note: noteOf((m) => m.appeals.note),
      isV2: false,
      v2Partial: false,
      yKind: "percent",
      series: [seriesFrom("reversal", "Reversal rate", "all", rows, (m) => m.appeals.reversal_rate)],
    },
    {
      id: "repeat-offenders",
      title: "Repeat-offender rate % (forum)",
      note: noteOf((m) => m.repeat_offenders?.note, "repeat_offenders"),
      isV2: true,
      v2Partial: v2Partial("repeat_offenders"),
      yKind: "percent",
      series: [
        seriesFrom(
          "forum",
          "Forum repeat-offender rate",
          "forum",
          rows,
          (m) => m.repeat_offenders?.forum_repeat_offender_rate,
        ),
      ],
    },
  ];
}

function buildTransparencySummary(
  metrics: TransparencyMetrics,
  periodStart: string,
  generatedAt: string | null,
): TransparencySummary {
  return {
    periodLabel: formatPeriodLabel(periodStart),
    generatedAt,
    noticesTotal: formatCount(metrics.notices.total_received),
    noticesListing: formatCount(metrics.notices.listings_received),
    noticesForum: formatCount(metrics.notices.forum_received),
    listingsHidden: formatCount(metrics.content_actions.listings_hidden),
    listingsRemoved: formatCount(metrics.content_actions.listings_removed),
    warningsSent: formatCount(metrics.content_actions.warnings_sent),
    forumPostsRemoved: formatCount(metrics.content_actions.forum_posts_removed),
    forumCommentsRemoved: formatCount(metrics.content_actions.forum_comments_removed),
    forumPostsLocked: formatCount(metrics.content_actions.forum_posts_locked),
    usersBanned: formatCount(metrics.suspensions.users_banned),
    forumUsersBanned: formatCount(metrics.suspensions.forum_users_banned),
    forumUsersMuted: formatCount(metrics.suspensions.forum_users_muted),
    // Unrecorded, not zero — the snapshot's own honesty fields.
    art24Cause: UNRECORDED_DISPLAY,
    authorityOrders:
      metrics.authority_orders.information_orders === null && metrics.authority_orders.injunctions === null
        ? UNRECORDED_DISPLAY
        : `${formatUnrecorded(metrics.authority_orders.information_orders)} / ${formatUnrecorded(metrics.authority_orders.injunctions)}`,
    appealsReceived: formatCount(metrics.complaints.appeals_received),
    appealsUpheld: formatCount(metrics.complaints.decisions_upheld),
    appealsRejected: formatCount(metrics.complaints.decisions_rejected),
    appealsClosed: formatCount(metrics.complaints.decisions_closed),
    noticeMedianHours: formatHours(metrics.time_to_action.notice_median_hours),
    appealMedianHours: formatHours(metrics.time_to_action.appeal_median_hours),
  };
}

export function buildCommunityHealthViewModel(input: ViewModelInput): CommunityHealthViewModel {
  const { weekly, snapshot, qtd, nowMs } = input;

  if (!weekly.success) {
    return {
      empty: false,
      stale: false,
      latestPeriodStart: null,
      latestGeneratedAt: null,
      kpis: [],
      charts: [],
      appealsLatestCounts: null,
      transparency: null,
      transparencyQtd: null,
      error: weekly.error.message,
    };
  }

  const rows = weekly.data;
  if (rows.length === 0) {
    return {
      empty: true,
      stale: false,
      latestPeriodStart: null,
      latestGeneratedAt: null,
      kpis: [],
      charts: [],
      appealsLatestCounts: null,
      transparency: snapshot.success
        ? snapshot.data
          ? buildTransparencySummary(snapshot.data.metrics, snapshot.data.period_start, snapshot.data.generated_at)
          : null
        : null,
      transparencyQtd:
        qtd.success && qtd.data
          ? buildTransparencySummary(qtd.data, currentQuarterWindow(new Date(nowMs)).start, null)
          : null,
      error: null,
    };
  }

  const latest = rows[0];
  const appeals = latest.metrics.appeals;
  return {
    empty: false,
    stale: isStaleWeek(latest.generated_at, nowMs),
    latestPeriodStart: latest.period_start,
    latestGeneratedAt: latest.generated_at,
    kpis: buildKpiTiles(latest),
    charts: buildCharts(rows),
    appealsLatestCounts: { upheld: appeals.upheld, rejected: appeals.rejected, closed: appeals.closed },
    transparency:
      snapshot.success && snapshot.data
        ? buildTransparencySummary(snapshot.data.metrics, snapshot.data.period_start, snapshot.data.generated_at)
        : null,
    transparencyQtd:
      qtd.success && qtd.data
        ? buildTransparencySummary(qtd.data, currentQuarterWindow(new Date(nowMs)).start, null)
        : null,
    error: null,
  };
}

// ============================================================================
// RPC fetchers — service_role only (house pattern: requireAdmin + admin rpc)
// ============================================================================

export async function getCommunityHealthWeekly(
  pLimit: number,
): Promise<ServerActionResult<readonly CommunityHealthWeeklyRow[]>> {
  await requireAdmin();

  const { data, error } = await createAdminClient().rpc("get_community_health_weekly", { p_limit: pLimit });

  if (error) {
    return serverActionError("Community health unavailable: weekly snapshots failed to load", "DATABASE_ERROR");
  }
  if (!Array.isArray(data)) {
    return serverActionError(
      "Community health unavailable: weekly snapshots returned an unexpected shape",
      "DATABASE_ERROR",
    );
  }
  return serverActionSuccess(data as readonly CommunityHealthWeeklyRow[]);
}

export async function getLatestTransparencySnapshot(): Promise<ServerActionResult<TransparencySnapshotRow | null>> {
  await requireAdmin();

  const { data, error } = await createAdminClient().rpc("get_latest_transparency_snapshot", {});

  if (error) {
    return serverActionError("Community health unavailable: transparency snapshot failed to load", "DATABASE_ERROR");
  }
  if (data === null || data === undefined) {
    return serverActionSuccess(null);
  }
  if (typeof data !== "object" || !("period_start" in data)) {
    return serverActionError(
      "Community health unavailable: transparency snapshot returned an unexpected shape",
      "DATABASE_ERROR",
    );
  }
  return serverActionSuccess(data as TransparencySnapshotRow);
}

export async function getTransparencyReportCurrentQuarter(
  now: Date = new Date(),
): Promise<ServerActionResult<TransparencyMetrics | null>> {
  await requireAdmin();

  const { start, end } = currentQuarterWindow(now);
  const { data, error } = await createAdminClient().rpc("compute_transparency_report", { p_start: start, p_end: end });

  if (error) {
    return serverActionError(
      "Community health unavailable: quarterly transparency report failed to load",
      "DATABASE_ERROR",
    );
  }
  if (data === null || data === undefined) {
    return serverActionSuccess(null);
  }
  if (typeof data !== "object" || !("notices" in data)) {
    return serverActionError(
      "Community health unavailable: quarterly transparency report returned an unexpected shape",
      "DATABASE_ERROR",
    );
  }
  return serverActionSuccess(data as TransparencyMetrics);
}
