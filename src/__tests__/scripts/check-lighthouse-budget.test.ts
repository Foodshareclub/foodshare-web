import { describe, expect, test } from "bun:test";
import { compare, extractDiagnostics, extractMetrics, median } from "../../../scripts/check-lighthouse-budget";

describe("check-lighthouse-budget helpers", () => {
  test("extractMetrics returns parsed values when all budgeted metrics exist", () => {
    const result = {
      categories: { performance: { score: 0.92 } },
      audits: {
        "largest-contentful-paint": { numericValue: 1850 },
        "total-blocking-time": { numericValue: 45 },
        "cumulative-layout-shift": { numericValue: 0.01 },
      },
    };
    expect(extractMetrics(result)).toEqual({
      performance: 0.92,
      lcp: 1850,
      tbt: 45,
      cls: 0.01,
    });
  });

  test("extractMetrics returns null when a budgeted metric is missing", () => {
    expect(extractMetrics({ categories: { performance: { score: 0.9 } }, audits: {} })).toBeNull();
  });

  test("median handles odd and even samples", () => {
    expect(median([300, 100, 200])).toBe(200);
    expect(median([400, 100, 200, 300])).toBe(250);
  });

  test("compare flags floor and ceiling breaches", () => {
    const violations = compare(
      { performance: 0.75, lcp: 3100, tbt: 350, cls: 0.2 },
      { performance: 0.9, lcp: 2500, tbt: 300, cls: 0.1 },
    );
    expect(violations).toHaveLength(4);
  });

  test("extractDiagnostics summarizes FCP, top bootup scripts, and heavy transfers", () => {
    const diags = extractDiagnostics({
      audits: {
        "first-contentful-paint": { numericValue: 2140.4 },
        "bootup-time": {
          details: {
            items: [
              { url: "http://127.0.0.1:3211/_next/static/chunks/app.js", total: 420.2 },
              { url: "http://127.0.0.1:3211/_next/static/chunks/tiny.js", total: 50 },
            ],
          },
        },
        "network-requests": {
          details: {
            items: [
              {
                url: "http://127.0.0.1:3211/forum",
                transferSize: 440_320,
                resourceType: "Document",
              },
              {
                url: "http://127.0.0.1:3211/icon.svg",
                transferSize: 2_000,
                resourceType: "Image",
              },
            ],
          },
        },
      },
    });
    expect(diags).toEqual([
      "FCP 2140ms",
      "top bootup: 420ms (chunks/app.js)",
      "largest transfers: 430KB Document forum",
    ]);
  });
});
