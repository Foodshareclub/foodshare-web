/**
 * Admin data-quality page load (t_fcf78b66).
 *
 * The home-radius pattern: mock the data module, await the server component,
 * and assert on the rendered tree — no DOM, no network. The endpoint's own
 * contract (counts windows, bounded recent, sweep stats, admin auth) is
 * pinned on the backend in admin-data-checks.test.ts.
 */

import { describe, expect, mock, test } from "bun:test";
import { renderToString } from "react-dom/server";

import type { DataChecksResponse } from "@/lib/api/admin-data-checks";

const FIXTURE: DataChecksResponse = {
  counts: {
    last24h: { null_rate: 2, unique_key: 1, fk_integrity: 0, total: 3 },
    last7d: { null_rate: 3, unique_key: 1, fk_integrity: 1, total: 5 },
  },
  recent: [
    {
      id: 1,
      check_name: "null_rate:posts:available_hours",
      rule_kind: "null_rate",
      table_name: "posts",
      row_id: "11111111-1111-1111-1111-111111111111",
      detail: { column: "available_hours" },
      write_path: "INSERT",
      detected_at: "2026-12-22T10:00:00.000Z",
      alerted_at: null,
    },
    {
      id: 2,
      check_name: "fk_integrity:post_reports:post_id",
      rule_kind: "fk_integrity",
      table_name: "post_reports",
      row_id: "22222222-2222-2222-2222-222222222222",
      detail: { column: "post_id" },
      write_path: "UPDATE",
      detected_at: "2026-12-21T09:30:00.000Z",
      alerted_at: "2026-12-21T10:00:00.000Z",
    },
  ],
  sweep: { totalRecorded: 5, lastViolationAt: "2026-12-22T10:00:00.000Z" },
};

let mockResult:
  { success: true; data: DataChecksResponse } | { success: false; error: { code: string; message: string } } = {
  success: true,
  data: FIXTURE,
};

mock.module("@/lib/api/admin-data-checks", () => ({
  getDataChecksAPI: async () => mockResult,
}));

// bun resolves next/cache without the Cache Components `io` named export;
// the page only calls it to mark the data hole request-dynamic.
mock.module("next/cache", () => ({ io: async () => {} }));

const { DataQualityContent } = await import("@/app/admin/data-quality/page");

async function renderPage(): Promise<string> {
  const tree = await DataQualityContent();
  // React SSR interleaves <!-- --> markers between adjacent text nodes;
  // strip them so phrase assertions see contiguous text.
  return renderToString(tree).replace(/<!--.*?-->/g, "");
}

describe("admin data-quality page", () => {
  test("renders per-rule-kind counts and the recent-violations table", async () => {
    mockResult = { success: true, data: FIXTURE };
    const text = await renderPage();

    expect(text).toContain("Post-write integrity ledger");
    // Counts table: both windows, every rule kind.
    for (const kind of ["null_rate", "unique_key", "fk_integrity"]) {
      expect(text).toContain(kind);
    }
    // Sweep strip reflects the ledger totals.
    expect(text).toContain("5 violations recorded");
    // Recent rows carry the ledger fields.
    expect(text).toContain("posts");
    expect(text).toContain("post_reports");
    expect(text).toContain("11111111-1111-1111-1111-111111111111");
    expect(text).toContain("INSERT");
    expect(text).toContain("UPDATE");
  });

  test("empty ledger renders the empty state", async () => {
    mockResult = {
      success: true,
      data: {
        counts: {
          last24h: { null_rate: 0, unique_key: 0, fk_integrity: 0, total: 0 },
          last7d: { null_rate: 0, unique_key: 0, fk_integrity: 0, total: 0 },
        },
        recent: [],
        sweep: { totalRecorded: 0, lastViolationAt: null },
      },
    };
    const text = await renderPage();
    expect(text).toContain("No violations recorded.");
    expect(text).toContain("0 violations recorded");
  });

  test("endpoint failure renders an error state, not a crash", async () => {
    mockResult = {
      success: false,
      error: { code: "UNAUTHORIZED", message: "Admin access required" },
    };
    const text = await renderPage();
    expect(text).toContain("Unable to load integrity data");
    expect(text).toContain("Admin access required");
  });
});
