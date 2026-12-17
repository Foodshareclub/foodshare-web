/**
 * Moderation queue reducer contract — the ordering must match
 * getPendingReports' ORDER BY exactly so live inserts land in the same tier
 * the initial fetch would have used (src/lib/data/reports.ts).
 */

import { describe, expect, test } from "bun:test";
import { applyReportChange, compareQueueRows, isInQueue, orderQueue, QUEUE_LIMIT } from "@/lib/moderation-queue";
import type { PostReport } from "@/lib/data/reports";

function makeReport(overrides: Partial<PostReport> & { id: string }): PostReport {
  return {
    post_id: 1,
    reporter_id: "reporter-1",
    reason: "spam",
    description: null,
    reporter_trusted: false,
    ai_analysis: null,
    ai_severity_score: null,
    ai_recommended_action: null,
    ai_confidence: null,
    status: "pending",
    moderator_id: null,
    moderator_action: null,
    moderator_notes: null,
    resolved_at: null,
    created_at: "2026-12-17T10:00:00Z",
    updated_at: "2026-12-17T10:00:00Z",
    ...overrides,
  } as PostReport;
}

describe("queue membership", () => {
  test("queue-eligible statuses", () => {
    expect(isInQueue("pending")).toBe(true);
    expect(isInQueue("ai_reviewed")).toBe(true);
    expect(isInQueue("under_review")).toBe(true);
    expect(isInQueue("resolved")).toBe(false);
    expect(isInQueue("dismissed")).toBe(false);
  });
});

describe("compareQueueRows — mirrors getPendingReports ORDER BY", () => {
  test("trusted flagger outranks severity", () => {
    const trusted = makeReport({ id: "a", reporter_trusted: true, ai_severity_score: 10 });
    const untrusted = makeReport({ id: "b", reporter_trusted: false, ai_severity_score: 99 });
    expect(compareQueueRows(trusted, untrusted)).toBeLessThan(0);
    expect(compareQueueRows(untrusted, trusted)).toBeGreaterThan(0);
  });

  test("severity desc within the trusted tier", () => {
    const high = makeReport({ id: "a", ai_severity_score: 90 });
    const low = makeReport({ id: "b", ai_severity_score: 20 });
    expect(compareQueueRows(high, low)).toBeLessThan(0);
  });

  test("null severity sorts last (nullsFirst: false)", () => {
    const scored = makeReport({ id: "a", ai_severity_score: 1 });
    const unscored = makeReport({ id: "b", ai_severity_score: null });
    expect(compareQueueRows(scored, unscored)).toBeLessThan(0);
    expect(compareQueueRows(unscored, scored)).toBeGreaterThan(0);
  });

  test("newest first within equal tiers", () => {
    const newer = makeReport({ id: "a", created_at: "2026-12-17T12:00:00Z" });
    const older = makeReport({ id: "b", created_at: "2026-12-17T09:00:00Z" });
    expect(compareQueueRows(newer, older)).toBeLessThan(0);
  });

  test("deterministic tiebreak on id", () => {
    const a = makeReport({ id: "a" });
    const b = makeReport({ id: "b" });
    expect(compareQueueRows(a, b)).not.toBe(0);
    expect(compareQueueRows(a, b)).toBe(-compareQueueRows(b, a));
  });
});

describe("applyReportChange", () => {
  test("INSERT of an eligible row lands in tier order", () => {
    const rows = [makeReport({ id: "low", ai_severity_score: 10 })];
    const next = applyReportChange(rows, {
      eventType: "INSERT",
      new: makeReport({ id: "high", ai_severity_score: 80 }),
    });
    expect(next.map((r) => r.id)).toEqual(["high", "low"]);
  });

  test("INSERT of a trusted row outranks an untrusted high-severity row", () => {
    const rows = [makeReport({ id: "untrusted", ai_severity_score: 99 })];
    const next = applyReportChange(rows, {
      eventType: "INSERT",
      new: makeReport({ id: "trusted", reporter_trusted: true, ai_severity_score: 5 }),
    });
    expect(next.map((r) => r.id)).toEqual(["trusted", "untrusted"]);
  });

  test("INSERT outside the queue statuses is ignored", () => {
    const rows = [makeReport({ id: "a" })];
    const next = applyReportChange(rows, {
      eventType: "INSERT",
      new: makeReport({ id: "b", status: "resolved" }),
    });
    expect(next).toBe(rows);
  });

  test("UPDATE to a queue status inserts the row", () => {
    const rows: PostReport[] = [];
    const next = applyReportChange(rows, {
      eventType: "UPDATE",
      new: makeReport({ id: "a", status: "ai_reviewed", ai_severity_score: 42 }),
    });
    expect(next.map((r) => r.id)).toEqual(["a"]);
  });

  test("UPDATE leaving the queue (resolved) removes the row", () => {
    const rows = [makeReport({ id: "a" }), makeReport({ id: "b" })];
    const next = applyReportChange(rows, {
      eventType: "UPDATE",
      new: { ...rows[0], status: "resolved" },
      old: rows[0],
    });
    expect(next.map((r) => r.id)).toEqual(["b"]);
  });

  test("UPDATE re-sorts when severity changes", () => {
    const rows = [makeReport({ id: "a", ai_severity_score: 90 }), makeReport({ id: "b", ai_severity_score: 10 })];
    const next = applyReportChange(rows, {
      eventType: "UPDATE",
      new: { ...rows[1], ai_severity_score: 95 },
      old: rows[1],
    });
    expect(next.map((r) => r.id)).toEqual(["b", "a"]);
  });

  test("UPDATE with no position-relevant change keeps array identity per row", () => {
    const rows = [makeReport({ id: "a" })];
    const next = applyReportChange(rows, {
      eventType: "UPDATE",
      new: { ...rows[0], moderator_notes: "seen" },
      old: rows[0],
    });
    expect(next.map((r) => r.id)).toEqual(["a"]);
    expect(next[0].moderator_notes).toBe("seen");
  });

  test("DELETE removes the row", () => {
    const rows = [makeReport({ id: "a" }), makeReport({ id: "b" })];
    const next = applyReportChange(rows, { eventType: "DELETE", new: null, old: rows[0] });
    expect(next.map((r) => r.id)).toEqual(["b"]);
  });

  test("queue is capped at QUEUE_LIMIT", () => {
    const rows = Array.from({ length: QUEUE_LIMIT + 5 }, (_, i) => makeReport({ id: `r${i}` }));
    const ordered = orderQueue(rows);
    expect(ordered.length).toBe(QUEUE_LIMIT);
  });
});
