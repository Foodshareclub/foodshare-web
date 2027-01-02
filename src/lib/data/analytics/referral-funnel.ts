import { guardAdmin } from "@/lib/data/admin-check";
import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ReferralFunnel, ReferralFunnelChannelRow, ReferralFunnelCodeRow, ReferralFunnelWeek } from "./types";

// ============================================================================
// Referral growth funnel (card t_ad9d7d80)
// ============================================================================
//
// share → landing → signup funnel per ref code / channel / week, joining
// user_events × referral_attributions × referral_codes.
//
// PRIVACY/ACCESS: this is the sanctioned IN-ESTATE row-level consumer — the
// admin client (service role) is required because owner-read RLS cannot
// aggregate across users (the card's gate: admin queries use the admin
// client, not createClient). The warehouse side is aggregate-only per the
// t_f970a9f9 ruling; nothing here feeds it.
//
// Double-count safety (per the plan):
//   * signups — counted from referral_attributions, whose invitee_id is
//     UNIQUE (first-touch-wins, ON CONFLICT DO NOTHING): one row per
//     invitee is structural. The best-effort referral_signup event mirror
//     is deliberately NOT the signup source.
//   * landings — referral_landing events are append-only (a user may land
//     repeatedly); the funnel dedupes to DISTINCT users per week bucket.
//   * shares — best-effort by design (ad-blocker loss tolerated), counted
//     as events, never deduped.

interface ReferralEventRow {
  user_id: string;
  event_type: string;
  event_data: Record<string, unknown> | null;
  created_at: string;
}

interface ReferralAttributionRow {
  code: string;
  invitee_id: string;
  attributed_at: string;
}

interface ReferralCodeRow {
  code: string;
  created_at: string;
}

/** Event types the funnel reads from user_events (signup comes from
 * referral_attributions — the structural source, not the event mirror). */
export const REFERRAL_FUNNEL_EVENT_TYPES = ["share_initiated", "share_completed", "referral_landing"] as const;

/** Monday-start week key ("YYYY-MM-DD") for a timestamp, UTC-deterministic. */
export function referralWeekStart(iso: string): string {
  const d = new Date(iso);
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const daysFromMonday = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - daysFromMonday);
  return x.toISOString().slice(0, 10);
}

function eventRef(row: ReferralEventRow): string | null {
  const ref = row.event_data?.ref;
  return typeof ref === "string" && ref.length > 0 ? ref : null;
}

function eventString(row: ReferralEventRow, key: string): string | null {
  const value = row.event_data?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Pure aggregation — the unit tests drive this directly with fixture rows.
 * See the section header for the double-count-safety rules.
 */
export function aggregateReferralFunnel(
  events: ReferralEventRow[],
  attributions: ReferralAttributionRow[],
  codes: ReferralCodeRow[],
  windowDays: number,
): ReferralFunnel {
  const weeks = new Map<
    string,
    { shares: number; sharesCompleted: number; landingUsers: Set<string>; signupInvitees: Set<string> }
  >();
  const weekBucket = (iso: string) => {
    const key = referralWeekStart(iso);
    let bucket = weeks.get(key);
    if (!bucket) {
      bucket = { shares: 0, sharesCompleted: 0, landingUsers: new Set(), signupInvitees: new Set() };
      weeks.set(key, bucket);
    }
    return bucket;
  };

  let shares = 0;
  const codeShares = new Map<string, number>();
  const codeLandingUsers = new Map<string, Set<string>>();
  const channelInitiated = new Map<string, number>();
  const channelCompleted = new Map<string, number>();

  for (const row of events) {
    const bucket = weekBucket(row.created_at);
    const ref = eventRef(row);
    if (row.event_type === "share_initiated") {
      shares++;
      bucket.shares++;
      if (ref) codeShares.set(ref, (codeShares.get(ref) ?? 0) + 1);
      const hint = eventString(row, "channel_hint") ?? "unknown";
      channelInitiated.set(hint, (channelInitiated.get(hint) ?? 0) + 1);
    } else if (row.event_type === "share_completed") {
      bucket.sharesCompleted++;
      const channel = eventString(row, "channel") ?? "unknown";
      channelCompleted.set(channel, (channelCompleted.get(channel) ?? 0) + 1);
    } else if (row.event_type === "referral_landing") {
      // Append-only events → dedup to distinct users per week bucket.
      bucket.landingUsers.add(row.user_id);
      if (ref) {
        let users = codeLandingUsers.get(ref);
        if (!users) {
          users = new Set();
          codeLandingUsers.set(ref, users);
        }
        users.add(row.user_id);
      }
    }
  }

  // Signups come from the attribution table: invitee_id UNIQUE makes one
  // row per invitee structural; the Set states the per-invitee uniqueness.
  const codeSignups = new Map<string, Set<string>>();
  for (const row of attributions) {
    weekBucket(row.attributed_at).signupInvitees.add(row.invitee_id);
    let invitees = codeSignups.get(row.code);
    if (!invitees) {
      invitees = new Set();
      codeSignups.set(row.code, invitees);
    }
    invitees.add(row.invitee_id);
  }

  const weekRows: ReferralFunnelWeek[] = [...weeks.entries()]
    .map(([week, b]) => ({
      week,
      shares: b.shares,
      sharesCompleted: b.sharesCompleted,
      landings: b.landingUsers.size,
      signups: b.signupInvitees.size,
    }))
    .sort((a, b) => a.week.localeCompare(b.week));

  const allCodes = new Set<string>([
    ...codeShares.keys(),
    ...codeLandingUsers.keys(),
    ...codeSignups.keys(),
    ...codes.map((c) => c.code),
  ]);
  const codeRows: ReferralFunnelCodeRow[] = [...allCodes]
    .map((code) => ({
      code,
      shares: codeShares.get(code) ?? 0,
      landings: codeLandingUsers.get(code)?.size ?? 0,
      signups: codeSignups.get(code)?.size ?? 0,
    }))
    .sort((a, b) => b.signups - a.signups || b.landings - a.landings || a.code.localeCompare(b.code));

  const channelNames = new Set<string>([...channelInitiated.keys(), ...channelCompleted.keys()]);
  const channelRows: ReferralFunnelChannelRow[] = [...channelNames]
    .map((channel) => ({
      channel,
      initiated: channelInitiated.get(channel) ?? 0,
      completed: channelCompleted.get(channel) ?? 0,
    }))
    .sort((a, b) => b.initiated - a.initiated || b.completed - a.completed);

  const totalLandings = weekRows.reduce((sum, w) => sum + w.landings, 0);

  return {
    windowDays,
    totals: {
      shares,
      landings: totalLandings,
      signups: attributions.length,
      codesMinted: codes.length,
    },
    weeks: weekRows,
    codes: codeRows,
    channels: channelRows,
  };
}

/**
 * Referral growth funnel for the admin analytics area.
 *
 * Admin client (service role) by design — owner-read RLS cannot aggregate
 * across users. Bounded pagination on user_events (PostgREST caps a single
 * select at 1000 rows); a 50-page ceiling keeps a runaway window bounded —
 * the funnel is a dashboard, not an export.
 */
export async function getReferralFunnel(windowDays = 90): Promise<ServerActionResult<ReferralFunnel>> {
  const guard = await guardAdmin();
  if (!guard.ok) {
    return serverActionError(guard.error, "FORBIDDEN");
  }
  try {
    const supabase = createAdminClient();
    const since = new Date(Date.now() - windowDays * 86_400_000).toISOString();
    const PAGE = 1000;
    const MAX_PAGES = 50;

    const fetchPaged = async <T>(
      build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
    ): Promise<T[]> => {
      const all: T[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const { data, error } = await build(page * PAGE, page * PAGE + PAGE - 1);
        if (error) throw new Error(error.message);
        const rows = data ?? [];
        all.push(...(rows as T[]));
        if (rows.length < PAGE) return all;
      }
      return all;
    };

    const [events, attributionsRes, codesRes] = await Promise.all([
      fetchPaged<ReferralEventRow>((from, to) =>
        supabase
          .from("user_events")
          .select("user_id, event_type, event_data, created_at")
          .in("event_type", [...REFERRAL_FUNNEL_EVENT_TYPES])
          .gte("created_at", since)
          .order("created_at", { ascending: true })
          .range(from, to),
      ),
      supabase
        .from("referral_attributions")
        .select("code, invitee_id, attributed_at")
        .gte("attributed_at", since)
        .order("attributed_at", { ascending: true })
        .range(0, 9999),
      supabase
        .from("referral_codes")
        .select("code, created_at")
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .range(0, 9999),
    ]);

    if (attributionsRes.error) throw new Error(attributionsRes.error.message);
    if (codesRes.error) throw new Error(codesRes.error.message);

    return serverActionSuccess(
      aggregateReferralFunnel(events, attributionsRes.data ?? [], codesRes.data ?? [], windowDays),
    );
  } catch (error) {
    console.error("Failed to fetch referral funnel:", error);
    return serverActionError("Failed to fetch referral funnel", "DATABASE_ERROR");
  }
}
