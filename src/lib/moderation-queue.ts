/**
 * Moderation Queue — realtime queue state
 *
 * Pure reducer for the admin moderation queue fed by Supabase Realtime
 * postgres_changes on `public.post_reports` (backend migration
 * 20261217100000_moderation_queue_realtime.sql).
 *
 * The ordering contract mirrors `getPendingReports` in
 * `src/lib/data/reports.ts` exactly, so a live-inserted row lands in the
 * same tier the initial fetch would have placed it in:
 *
 *   1. status IN (pending, ai_reviewed, under_review)   — queue membership
 *   2. reporter_trusted DESC                             — DSA Art. 16(3)
 *   3. ai_severity_score DESC, nulls last                — AI triage
 *   4. created_at DESC                                   — newest first
 *
 * UPDATE events carry full rows (REPLICA IDENTITY FULL), so an AI-tiering or
 * moderator-resolution event re-sorts or removes without a re-read.
 */

import type { PostReport } from "@/lib/data/reports";

/** Statuses that belong in the pending queue (mirrors getPendingReports). */
export const QUEUE_STATUSES: readonly PostReport["status"][] = ["pending", "ai_reviewed", "under_review"];

/** Queue cap mirroring the getPendingReports default limit. */
export const QUEUE_LIMIT = 50;

export function isInQueue(status: PostReport["status"]): boolean {
  return QUEUE_STATUSES.includes(status);
}

/**
 * Total order matching getPendingReports' ORDER BY clause.
 * Positive when `a` should appear after `b`.
 */
export function compareQueueRows(a: PostReport, b: PostReport): number {
  // 1. trusted flaggers first (DESC on boolean)
  if (a.reporter_trusted !== b.reporter_trusted) {
    return a.reporter_trusted ? -1 : 1;
  }
  // 2. AI severity DESC, nulls last (nullsFirst: false)
  const sa = a.ai_severity_score;
  const sb = b.ai_severity_score;
  if (sa !== sb) {
    if (sa === null || sa === undefined) return 1;
    if (sb === null || sb === undefined) return -1;
    return sb - sa;
  }
  // 3. newest first
  const ta = Date.parse(a.created_at);
  const tb = Date.parse(b.created_at);
  if (ta !== tb) return tb - ta;
  // 4. stable tiebreak on id so re-sorting is deterministic
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Sort a rows array into queue order and cap at QUEUE_LIMIT. */
export function orderQueue(rows: PostReport[]): PostReport[] {
  return [...rows].sort(compareQueueRows).slice(0, QUEUE_LIMIT);
}

/**
 * Apply one postgres_changes payload to the queue.
 *
 * - INSERT: add when the row is queue-eligible, then re-order.
 * - UPDATE: full new record; re-order when still eligible, drop when the
 *   status left the queue (resolved/dismissed) — a moderator's own resolution
 *   removes the row without a refresh.
 * - DELETE: drop by id.
 *
 * Returns the same array reference when nothing changes, so React can skip
 * re-renders on irrelevant events.
 */
export function applyReportChange(
  rows: PostReport[],
  payload: {
    eventType: "INSERT" | "UPDATE" | "DELETE";
    new: Partial<PostReport> | null;
    old?: Partial<PostReport> | null;
  },
): PostReport[] {
  if (payload.eventType === "DELETE") {
    const id = payload.old?.id;
    if (!id) return rows;
    const next = rows.filter((r) => r.id !== id);
    return next.length === rows.length ? rows : next;
  }

  const record = payload.new;
  if (!record?.id || !record.status) return rows;
  const existingIndex = rows.findIndex((r) => r.id === record.id);

  if (!isInQueue(record.status)) {
    if (existingIndex === -1) return rows;
    const next = rows.filter((r) => r.id !== record.id);
    return next;
  }

  const merged = { ...rows[existingIndex], ...record } as PostReport;
  if (existingIndex === -1) {
    return orderQueue([...rows, merged]);
  }
  // UPDATE: re-order only when the row's position-relevant fields changed.
  const before = rows[existingIndex];
  const positionChanged =
    before.reporter_trusted !== merged.reporter_trusted ||
    before.ai_severity_score !== merged.ai_severity_score ||
    before.created_at !== merged.created_at;
  if (!positionChanged) {
    const next = [...rows];
    next[existingIndex] = merged;
    return next;
  }
  return orderQueue(rows.filter((r) => r.id !== record.id).concat(merged));
}
