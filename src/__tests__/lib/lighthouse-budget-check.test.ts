import { describe, expect, test } from "bun:test";
import {
  compare,
  extractMetrics,
  findFailedPageResource,
  median,
  medianMeasurements,
} from "../../../scripts/check-lighthouse-budget";

/**
 * The Lighthouse budget check's pure logic: metric extraction, median
 * reduction, and budget comparison. Same shape as the bundle-size check's
 * tests — the browser-dependent half is proven by the gate itself, not here.
 */

const lighthouseResult = {
  categories: { performance: { score: 0.87 } },
  audits: {
    "largest-contentful-paint": { numericValue: 2400 },
    "total-blocking-time": { numericValue: 150 },
    "cumulative-layout-shift": { numericValue: 0.05 },
  },
};

describe("extractMetrics", () => {
  test("pulls the four budgeted metrics out of a Lighthouse result", () => {
    expect(extractMetrics(lighthouseResult)).toEqual({
      performance: 0.87,
      lcp: 2400,
      tbt: 150,
      cls: 0.05,
    });
  });

  test("a result missing a metric is null, never a zero", () => {
    // A zero LCP would sail under every ceiling; the gate must see the hole.
    const missing = {
      categories: lighthouseResult.categories,
      audits: {
        "largest-contentful-paint": lighthouseResult.audits["largest-contentful-paint"],
        "cumulative-layout-shift": lighthouseResult.audits["cumulative-layout-shift"],
      },
    };
    expect(extractMetrics(missing)).toBeNull();
  });

  test("a non-number score is null", () => {
    expect(
      extractMetrics({
        categories: { performance: { score: null } },
        audits: lighthouseResult.audits,
      }),
    ).toBeNull();
  });

  test("garbage input is null", () => {
    expect(extractMetrics(undefined)).toBeNull();
    expect(extractMetrics({})).toBeNull();
  });
});

describe("findFailedPageResource", () => {
  test("rejects a half-loaded app even when Lighthouse reports all metrics", () => {
    const origin = "http://localhost:3211";
    expect(
      findFailedPageResource(
        [{ url: `${origin}/_next/static/chunks/home.js?debug=1`, resourceType: "Script", statusCode: 500 }],
        origin,
      ),
    ).toBe("HTTP 500 for /_next/static/chunks/home.js");
  });

  test("allows successful assets and leaves unrelated requests outside this check", () => {
    const origin = "http://localhost:3211";
    expect(
      findFailedPageResource(
        [
          { url: `${origin}/styles.css`, resourceType: "Stylesheet", statusCode: 200 },
          { url: `${origin}/cover.jpg`, resourceType: "Image", statusCode: 404 },
          { url: "https://example.com/script.js", resourceType: "Script", statusCode: 503 },
        ],
        origin,
      ),
    ).toBeUndefined();
  });
});

describe("median", () => {
  test("odd count takes the middle value", () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  test("even count averages the two middles", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  test("does not mutate the input", () => {
    const input = [3, 1, 2];
    median(input);
    expect(input).toEqual([3, 1, 2]);
  });
});

describe("medianMeasurements", () => {
  test("reduces each metric independently", () => {
    const medians = medianMeasurements([
      { performance: 0.9, lcp: 1000, tbt: 100, cls: 0.01 },
      { performance: 0.7, lcp: 3000, tbt: 300, cls: 0.03 },
      { performance: 0.8, lcp: 2000, tbt: 200, cls: 0.02 },
    ]);
    expect(medians).toEqual({
      performance: 0.8,
      lcp: 2000,
      tbt: 200,
      cls: 0.02,
    });
  });
});

describe("compare", () => {
  const budget = { performance: 0.7, lcp: 3000, tbt: 300, cls: 0.1 };

  test("within every bound is no violation", () => {
    expect(compare({ performance: 0.8, lcp: 2000, tbt: 200, cls: 0.05 }, budget)).toEqual([]);
  });

  test("equal to the bound is a pass — the bound is the worst acceptable value", () => {
    expect(compare({ performance: 0.7, lcp: 3000, tbt: 300, cls: 0.1 }, budget)).toEqual([]);
  });

  test("a score below the floor is a violation", () => {
    const violations = compare({ performance: 0.6, lcp: 1000, tbt: 100, cls: 0.01 }, budget);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("performance score");
  });

  test("each ceiling over its bound is a violation, named with the number", () => {
    const violations = compare({ performance: 0.9, lcp: 4000, tbt: 500, cls: 0.2 }, budget);
    expect(violations).toHaveLength(3);
    expect(violations.join("\n")).toContain("LCP 4000ms");
    expect(violations.join("\n")).toContain("TBT 500ms");
    expect(violations.join("\n")).toContain("CLS 0.200");
  });

  test("a budget without a bound skips that metric", () => {
    expect(compare({ performance: 0.1, lcp: 99999, tbt: 99999, cls: 999 }, {})).toEqual([]);
  });
});
