/**
 * Unit tests for `src/lib/observability/metrics.ts` (t_c0a64642).
 *
 * Coverage follows the architect matrix on t_960d0053 (comment 9542, grounded
 * at foodshare-web f5de6a9b). Only globals are faked: Date.now via
 * setSystemTime, performance.getEntriesByType, PerformanceObserver,
 * console.warn, and process.env.NODE_ENV. The module under test is never
 * mocked. Query-suffixed dynamic imports re-execute the module in Bun
 * (verified by probe), so observer/dev-exposure scenarios that need a
 * pristine import run in this same file with fresh imports.
 *
 * PINNED DEFECTS (asserted as actual behavior, production code untouched):
 *  1. recordRealtimeDisconnected never accumulates disconnection time, so
 *     totalDisconnectionTimeMs is always 0 and uptimePercent always 100.
 *  2. reset() does not clear webVitals; previously recorded vitals survive.
 *  3. getMetrics() shares each endpoint's `latencies` array by reference.
 */

import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  getMetricsCollector,
  getPerformanceMetrics,
  recordAPIRequest,
  recordCacheHit,
  recordCacheMiss,
  recordRealtimeConnected,
  recordRealtimeDisconnected,
  recordRealtimeMessage,
  recordRealtimeReconnect,
  resetMetrics,
  type APIMetrics,
  type EndpointMetrics,
  type MetricEvent,
  type PerformanceMetrics,
  type RealtimeMetricsData,
  type WebVitals,
} from "@/lib/observability/metrics";

type MetricsModule = typeof import("@/lib/observability/metrics");

const T0 = 1_700_000_000_000;

async function freshMetrics(suffix: string): Promise<MetricsModule> {
  const specifier = `@/lib/observability/metrics?fresh=${suffix}`;
  return (await import(specifier)) as MetricsModule;
}

function advanceTo(ms: number): void {
  setSystemTime(new Date(ms));
}

// ---------------------------------------------------------------------------
// Type-only exports (compile-time shape; runtime checks pin field values)
// ---------------------------------------------------------------------------

describe("type-only exports", () => {
  test("interface literals conform to every exported type", () => {
    const api: APIMetrics = {
      requestCount: 1,
      successCount: 1,
      errorCount: 0,
      errorRate: 0,
      avgLatencyMs: 10,
      p50LatencyMs: 10,
      p95LatencyMs: 10,
      p99LatencyMs: 10,
      cacheHitRate: 1,
      byEndpoint: {},
      byErrorCode: {},
    };
    const endpoint: EndpointMetrics = {
      requestCount: 1,
      successCount: 1,
      errorCount: 0,
      avgLatencyMs: 10,
      latencies: [10],
    };
    const realtime: RealtimeMetricsData = {
      uptimePercent: 100,
      totalConnectionTimeMs: 0,
      totalDisconnectionTimeMs: 0,
      reconnectCount: 0,
      messagesReceived: 0,
      avgMessageLatencyMs: 0,
    };
    const vitals: WebVitals = {
      ttfb: null,
      fcp: null,
      lcp: null,
      fid: null,
      cls: null,
      inp: null,
    };
    const perf: PerformanceMetrics = {
      api,
      realtime,
      webVitals: vitals,
      startedAt: 1,
      updatedAt: 2,
    };
    const event: MetricEvent = {
      type: "api_request",
      endpoint: "/x",
      latencyMs: 10,
      timestamp: 1,
    };
    const errorEvent: MetricEvent = {
      type: "api_error",
      endpoint: "/x",
      errorCode: "E1",
      timestamp: 1,
    };

    expect(perf.api.byEndpoint).toEqual({});
    expect(endpoint.latencies).toEqual([10]);
    expect(event.type).toBe("api_request");
    expect(errorEvent.errorCode).toBe("E1");
  });
});

// ---------------------------------------------------------------------------
// Singleton + fresh state
// ---------------------------------------------------------------------------

describe("getMetricsCollector singleton", () => {
  beforeEach(() => {
    advanceTo(T0);
    resetMetrics();
  });

  test("returns the identical instance on repeated calls", () => {
    expect(getMetricsCollector()).toBe(getMetricsCollector());
  });

  test("record* delegates share the singleton state", () => {
    recordCacheHit();
    expect(getMetricsCollector().getMetrics().api.cacheHitRate).toBe(1);
  });
});

describe("fresh state", () => {
  test("fresh import starts zeroed with all vitals null", async () => {
    const originalGetEntries = performance.getEntriesByType.bind(performance);
    const originalObserver = (globalThis as Record<string, unknown>).PerformanceObserver;
    const originalWindowObserver = (window as unknown as Record<string, unknown>).PerformanceObserver;
    try {
      advanceTo(T0);
      performance.getEntriesByType = (() => []) as typeof performance.getEntriesByType;
      delete (globalThis as Record<string, unknown>).PerformanceObserver;
      delete (window as unknown as Record<string, unknown>).PerformanceObserver;
      const mod = await freshMetrics("zeroed");
      const m = mod.getPerformanceMetrics();
      expect(m.startedAt).toBe(T0);
      expect(m.updatedAt).toBe(T0);
      expect(m.api).toMatchObject({
        requestCount: 0,
        successCount: 0,
        errorCount: 0,
        errorRate: 0,
        avgLatencyMs: 0,
        p50LatencyMs: 0,
        p95LatencyMs: 0,
        p99LatencyMs: 0,
        cacheHitRate: 0,
        byEndpoint: {},
        byErrorCode: {},
      });
      expect(m.realtime).toEqual({
        uptimePercent: 100,
        totalConnectionTimeMs: 0,
        totalDisconnectionTimeMs: 0,
        reconnectCount: 0,
        messagesReceived: 0,
        avgMessageLatencyMs: 0,
      });
      expect(m.webVitals).toEqual({
        ttfb: null,
        fcp: null,
        lcp: null,
        fid: null,
        cls: null,
        inp: null,
      });
    } finally {
      performance.getEntriesByType = originalGetEntries;
      if (originalObserver !== undefined)
        (globalThis as Record<string, unknown>).PerformanceObserver = originalObserver;
      if (originalWindowObserver !== undefined)
        (window as unknown as Record<string, unknown>).PerformanceObserver = originalWindowObserver;
    }
  });
});

// ---------------------------------------------------------------------------
// recordAPIRequest / getPerformanceMetrics().api
// ---------------------------------------------------------------------------

describe("recordAPIRequest", () => {
  beforeEach(() => {
    advanceTo(T0);
    resetMetrics();
  });

  test("success increments counts and feeds the latency average", () => {
    recordAPIRequest("/a", 100, true);
    recordAPIRequest("/a", 300, true);
    const api = getPerformanceMetrics().api;
    expect(api.requestCount).toBe(2);
    expect(api.successCount).toBe(2);
    expect(api.errorCount).toBe(0);
    expect(api.errorRate).toBe(0);
    expect(api.avgLatencyMs).toBe(200);
  });

  test("failure increments errorCount and errorRate", () => {
    recordAPIRequest("/a", 10, true);
    recordAPIRequest("/a", 20, false);
    recordAPIRequest("/a", 30, false);
    const api = getPerformanceMetrics().api;
    expect(api.requestCount).toBe(3);
    expect(api.successCount).toBe(1);
    expect(api.errorCount).toBe(2);
    expect(api.errorRate).toBeCloseTo(2 / 3);
  });

  test("errorCode counted only on failure and accumulates", () => {
    recordAPIRequest("/a", 10, true, "OK");
    recordAPIRequest("/a", 10, false, "E_CONN");
    recordAPIRequest("/a", 10, false, "E_CONN");
    recordAPIRequest("/a", 10, false, "E_TIMEOUT");
    recordAPIRequest("/a", 10, false);
    recordAPIRequest("/a", 10, false, "");
    expect(getPerformanceMetrics().api.byErrorCode).toEqual({
      E_CONN: 2,
      E_TIMEOUT: 1,
    });
  });

  test("per-endpoint aggregation is independent and accumulates", () => {
    recordAPIRequest("/a", 100, true);
    recordAPIRequest("/a", 200, false);
    recordAPIRequest("/b", 50, true);
    const { byEndpoint } = getPerformanceMetrics().api;
    expect(byEndpoint["/a"]).toMatchObject({
      requestCount: 2,
      successCount: 1,
      errorCount: 1,
      avgLatencyMs: 150,
    });
    expect(byEndpoint["/a"].latencies).toEqual([100, 200]);
    expect(byEndpoint["/b"]).toMatchObject({
      requestCount: 1,
      successCount: 1,
      errorCount: 0,
      avgLatencyMs: 50,
    });
  });

  test("percentiles: empty -> 0, single value -> that value", () => {
    expect(getPerformanceMetrics().api).toMatchObject({
      p50LatencyMs: 0,
      p95LatencyMs: 0,
      p99LatencyMs: 0,
    });
    recordAPIRequest("/a", 42, true);
    expect(getPerformanceMetrics().api).toMatchObject({
      p50LatencyMs: 42,
      p95LatencyMs: 42,
      p99LatencyMs: 42,
    });
  });

  test("percentiles use ceil(p/100*n)-1 over a sorted copy of 1..100", () => {
    for (let i = 100; i >= 1; i--) recordAPIRequest("/a", i, true);
    const api = getPerformanceMetrics().api;
    expect(api.p50LatencyMs).toBe(50);
    expect(api.p95LatencyMs).toBe(95);
    expect(api.p99LatencyMs).toBe(99);
    // Stored order is insertion order; repeated reads give identical results.
    expect(getPerformanceMetrics().api.byEndpoint["/a"].latencies[0]).toBe(100);
  });

  test("global history caps at 1000, dropping the oldest; counts are uncapped", () => {
    recordAPIRequest("/a", 1, true);
    for (let i = 0; i < 1000; i++) recordAPIRequest("/a", 10, true);
    const api = getPerformanceMetrics().api;
    expect(api.requestCount).toBe(1001);
    expect(api.avgLatencyMs).toBe(10);
    expect(api.p50LatencyMs).toBe(10);
  });

  test("per-endpoint history caps at 100, dropping the oldest", () => {
    recordAPIRequest("/a", 1, true);
    for (let i = 0; i < 100; i++) recordAPIRequest("/a", 10, true);
    const ep = getPerformanceMetrics().api.byEndpoint["/a"];
    expect(ep.requestCount).toBe(101);
    expect(ep.latencies).toHaveLength(100);
    expect(ep.latencies[0]).toBe(10);
    expect(ep.avgLatencyMs).toBe(10);
  });

  test("no validation: negative, NaN and Infinity latencies propagate without throwing", () => {
    expect(() => recordAPIRequest("/a", -5, true)).not.toThrow();
    expect(getPerformanceMetrics().api.avgLatencyMs).toBe(-5);
    recordAPIRequest("/a", Number.NaN, true);
    expect(Number.isNaN(getPerformanceMetrics().api.avgLatencyMs)).toBe(true);
    resetMetrics();
    recordAPIRequest("/a", Number.POSITIVE_INFINITY, true);
    expect(getPerformanceMetrics().api.avgLatencyMs).toBe(Number.POSITIVE_INFINITY);
  });

  test("snapshot: scalar mutation is isolated, latencies array is shared by reference (pinned)", () => {
    recordAPIRequest("/a", 10, true);
    const first = getPerformanceMetrics();
    first.api.byEndpoint["/a"].requestCount = 999;
    first.api.byEndpoint["/a"].latencies.push(1000);
    const second = getPerformanceMetrics();
    expect(second.api.byEndpoint["/a"].requestCount).toBe(1);
    // Pinned defect: the pushed value leaked into internal state.
    expect(second.api.byEndpoint["/a"].latencies).toEqual([10, 1000]);
  });
});

// ---------------------------------------------------------------------------
// Cache recorders
// ---------------------------------------------------------------------------

describe("recordCacheHit / recordCacheMiss", () => {
  beforeEach(() => {
    advanceTo(T0);
    resetMetrics();
  });

  test("no cache activity -> cacheHitRate 0 (no divide-by-zero)", () => {
    expect(getPerformanceMetrics().api.cacheHitRate).toBe(0);
  });

  test("hit-only -> 1, miss-only -> 0, 1 hit + 3 misses -> 0.25", () => {
    recordCacheHit();
    expect(getPerformanceMetrics().api.cacheHitRate).toBe(1);
    resetMetrics();
    recordCacheMiss();
    recordCacheMiss();
    expect(getPerformanceMetrics().api.cacheHitRate).toBe(0);
    resetMetrics();
    recordCacheHit();
    recordCacheMiss();
    recordCacheMiss();
    recordCacheMiss();
    expect(getPerformanceMetrics().api.cacheHitRate).toBe(0.25);
  });
});

// ---------------------------------------------------------------------------
// Realtime recorders
// ---------------------------------------------------------------------------

describe("realtime recorders", () => {
  beforeEach(() => {
    advanceTo(T0);
    resetMetrics();
  });

  test("connect -> disconnect accumulates elapsed connection time", () => {
    recordRealtimeConnected();
    advanceTo(T0 + 2000);
    recordRealtimeDisconnected();
    const rt = getPerformanceMetrics().realtime;
    expect(rt.totalConnectionTimeMs).toBe(2000);
    // Pinned defect 1: disconnection time is never accumulated.
    expect(rt.totalDisconnectionTimeMs).toBe(0);
    expect(rt.uptimePercent).toBe(100);
  });

  test("second connect while connected does not re-stamp", () => {
    recordRealtimeConnected();
    advanceTo(T0 + 1000);
    recordRealtimeConnected();
    advanceTo(T0 + 2000);
    recordRealtimeDisconnected();
    expect(getPerformanceMetrics().realtime.totalConnectionTimeMs).toBe(2000);
  });

  test("disconnect while never connected is a no-op", () => {
    recordRealtimeDisconnected();
    expect(getPerformanceMetrics().realtime).toMatchObject({
      totalConnectionTimeMs: 0,
      totalDisconnectionTimeMs: 0,
      uptimePercent: 100,
    });
  });

  test("in-flight connection counts toward totalConnectionTimeMs", () => {
    recordRealtimeConnected();
    advanceTo(T0 + 3000);
    expect(getPerformanceMetrics().realtime.totalConnectionTimeMs).toBe(3000);
    advanceTo(T0 + 4500);
    expect(getPerformanceMetrics().realtime.totalConnectionTimeMs).toBe(4500);
  });

  test("recordRealtimeReconnect increments reconnectCount only", () => {
    recordRealtimeReconnect();
    recordRealtimeReconnect();
    const rt = getPerformanceMetrics().realtime;
    expect(rt.reconnectCount).toBe(2);
    expect(rt.totalConnectionTimeMs).toBe(0);
    expect(rt.messagesReceived).toBe(0);
  });

  test("recordRealtimeMessage without latency keeps avgMessageLatencyMs 0", () => {
    recordRealtimeMessage();
    recordRealtimeMessage();
    const rt = getPerformanceMetrics().realtime;
    expect(rt.messagesReceived).toBe(2);
    expect(rt.avgMessageLatencyMs).toBe(0);
  });

  test("recordRealtimeMessage averages latencies and caps history at 100", () => {
    recordRealtimeMessage(10);
    recordRealtimeMessage(20);
    expect(getPerformanceMetrics().realtime.avgMessageLatencyMs).toBe(15);
    resetMetrics();
    recordRealtimeMessage(1);
    for (let i = 0; i < 100; i++) recordRealtimeMessage(10);
    const rt = getPerformanceMetrics().realtime;
    expect(rt.messagesReceived).toBe(101);
    expect(rt.avgMessageLatencyMs).toBe(10);
  });

  test("updatedAt tracks the call-time clock", () => {
    advanceTo(T0 + 777);
    expect(getPerformanceMetrics().updatedAt).toBe(T0 + 777);
  });
});

// ---------------------------------------------------------------------------
// resetMetrics
// ---------------------------------------------------------------------------

describe("resetMetrics", () => {
  test("clears counters, maps, realtime state and re-stamps startedAt", () => {
    advanceTo(T0);
    recordAPIRequest("/a", 10, false, "E1");
    recordCacheHit();
    recordRealtimeConnected();
    advanceTo(T0 + 1000);
    recordRealtimeMessage(5);
    recordRealtimeReconnect();
    advanceTo(T0 + 5000);
    resetMetrics();
    const m = getPerformanceMetrics();
    expect(m.startedAt).toBe(T0 + 5000);
    expect(m.api).toMatchObject({
      requestCount: 0,
      successCount: 0,
      errorCount: 0,
      errorRate: 0,
      avgLatencyMs: 0,
      byEndpoint: {},
      byErrorCode: {},
    });
    expect(m.realtime).toMatchObject({
      totalConnectionTimeMs: 0,
      reconnectCount: 0,
      messagesReceived: 0,
      avgMessageLatencyMs: 0,
    });
  });

  test("PINNED DEFECT 2: webVitals set before reset survive reset", async () => {
    const originalGetEntries = performance.getEntriesByType.bind(performance);
    try {
      advanceTo(T0);
      performance.getEntriesByType = ((type: string) =>
        type === "navigation" ? [{ requestStart: 5, responseStart: 105 }] : []) as typeof performance.getEntriesByType;
      const mod = await freshMetrics("reset-vitals");
      expect(mod.getPerformanceMetrics().webVitals.ttfb).toBe(100);
      mod.resetMetrics();
      // Actual behavior: ttfb is stale, not cleared.
      expect(mod.getPerformanceMetrics().webVitals.ttfb).toBe(100);
    } finally {
      performance.getEntriesByType = originalGetEntries;
    }
  });
});

// ---------------------------------------------------------------------------
// initWebVitals (constructor) via fresh imports with global fakes
// ---------------------------------------------------------------------------

type ObserverCallback = (list: { getEntries: () => unknown[] }) => void;

class FakePerformanceObserver {
  static instances: FakePerformanceObserver[] = [];
  observed: unknown[] = [];
  constructor(public callback: ObserverCallback) {
    FakePerformanceObserver.instances.push(this);
  }
  observe(options: unknown): void {
    this.observed.push(options);
  }
  disconnect(): void {}
  emit(entries: unknown[]): void {
    this.callback({ getEntries: () => entries });
  }
}

function installEntries(entriesByType: Record<string, unknown[]>): void {
  performance.getEntriesByType = ((type: string) => entriesByType[type] ?? []) as typeof performance.getEntriesByType;
}

function installObserver(): void {
  FakePerformanceObserver.instances = [];
  (globalThis as Record<string, unknown>).PerformanceObserver = FakePerformanceObserver;
  (window as unknown as Record<string, unknown>).PerformanceObserver = FakePerformanceObserver;
}

function uninstallObserver(originalGlobal: unknown, originalWindow: unknown): void {
  if (originalGlobal === undefined) delete (globalThis as Record<string, unknown>).PerformanceObserver;
  else (globalThis as Record<string, unknown>).PerformanceObserver = originalGlobal;
  if (originalWindow === undefined) delete (window as unknown as Record<string, unknown>).PerformanceObserver;
  else (window as unknown as Record<string, unknown>).PerformanceObserver = originalWindow;
}

describe("initWebVitals", () => {
  const savedGetEntries = performance.getEntriesByType.bind(performance);
  const savedGlobalObserver = (globalThis as Record<string, unknown>).PerformanceObserver;
  const savedWindowObserver = (window as unknown as Record<string, unknown>).PerformanceObserver;

  afterEach(() => {
    performance.getEntriesByType = savedGetEntries;
    uninstallObserver(savedGlobalObserver, savedWindowObserver);
  });

  test("TTFB from navigation entry; FCP only from first-contentful-paint", async () => {
    installObserver();
    installEntries({
      navigation: [{ requestStart: 10, responseStart: 110 }],
      paint: [
        { name: "first-paint", startTime: 50 },
        { name: "first-contentful-paint", startTime: 123 },
      ],
    });
    const mod = await freshMetrics("vitals-basic");
    expect(mod.getPerformanceMetrics().webVitals).toMatchObject({
      ttfb: 100,
      fcp: 123,
    });
    expect(FakePerformanceObserver.instances).toHaveLength(3);
    expect(FakePerformanceObserver.instances[0].observed).toEqual([
      { type: "largest-contentful-paint", buffered: true },
    ]);
    expect(FakePerformanceObserver.instances[1].observed).toEqual([{ type: "layout-shift", buffered: true }]);
    expect(FakePerformanceObserver.instances[2].observed).toEqual([{ type: "first-input", buffered: true }]);
  });

  test("absent navigation/paint entries leave ttfb and fcp null", async () => {
    installObserver();
    installEntries({
      navigation: [],
      paint: [{ name: "first-paint", startTime: 50 }],
    });
    const mod = await freshMetrics("vitals-empty");
    expect(mod.getPerformanceMetrics().webVitals).toMatchObject({
      ttfb: null,
      fcp: null,
    });
  });

  test("LCP takes the last entry; empty callback leaves lcp null", async () => {
    installObserver();
    installEntries({});
    const mod = await freshMetrics("vitals-lcp");
    mod.getMetricsCollector(); // lazy: constructs + initWebVitals
    FakePerformanceObserver.instances[0].emit([]);
    expect(mod.getPerformanceMetrics().webVitals.lcp).toBeNull();
    FakePerformanceObserver.instances[0].emit([{ startTime: 10 }, { startTime: 20 }]);
    expect(mod.getPerformanceMetrics().webVitals.lcp).toBe(20);
  });

  test("CLS sums only !hadRecentInput entries, accumulates, missing value counts as 0", async () => {
    installObserver();
    installEntries({});
    const mod = await freshMetrics("vitals-cls");
    mod.getMetricsCollector(); // lazy construction
    FakePerformanceObserver.instances[1].emit([
      { value: 0.1, hadRecentInput: false },
      { value: 0.5, hadRecentInput: true },
      { value: 0.2, hadRecentInput: false },
    ]);
    expect(mod.getPerformanceMetrics().webVitals.cls).toBeCloseTo(0.3);
    FakePerformanceObserver.instances[1].emit([{ hadRecentInput: false }, { value: 0.05, hadRecentInput: false }]);
    expect(mod.getPerformanceMetrics().webVitals.cls).toBeCloseTo(0.35);
  });

  test("FID uses the first entry; falsy processingStart leaves fid null", async () => {
    installObserver();
    installEntries({});
    const mod = await freshMetrics("vitals-fid");
    mod.getMetricsCollector(); // lazy construction
    FakePerformanceObserver.instances[2].emit([
      { startTime: 40, processingStart: 100 },
      { startTime: 1, processingStart: 9 },
    ]);
    expect(mod.getPerformanceMetrics().webVitals.fid).toBe(60);
    const mod2 = await freshMetrics("vitals-fid-zero");
    // Second fresh import appended three more observers; use its FID observer.
    FakePerformanceObserver.instances[FakePerformanceObserver.instances.length - 1].emit([
      { startTime: 40, processingStart: 0 },
    ]);
    expect(mod2.getPerformanceMetrics().webVitals.fid).toBeNull();
  });

  test("inp is never assigned, even after all observers fire", async () => {
    installObserver();
    installEntries({ navigation: [{ requestStart: 0, responseStart: 30 }] });
    const mod = await freshMetrics("vitals-inp");
    mod.getMetricsCollector(); // lazy construction
    FakePerformanceObserver.instances[0].emit([{ startTime: 10 }]);
    FakePerformanceObserver.instances[1].emit([{ value: 0.1, hadRecentInput: false }]);
    FakePerformanceObserver.instances[2].emit([{ startTime: 10, processingStart: 20 }]);
    expect(mod.getPerformanceMetrics().webVitals.inp).toBeNull();
  });

  test("PerformanceObserver absent -> only TTFB/FCP, no throw", async () => {
    delete (globalThis as Record<string, unknown>).PerformanceObserver;
    delete (window as unknown as Record<string, unknown>).PerformanceObserver;
    installEntries({
      navigation: [{ requestStart: 0, responseStart: 77 }],
      paint: [{ name: "first-contentful-paint", startTime: 88 }],
    });
    const mod = await freshMetrics("vitals-no-observer");
    expect(mod.getPerformanceMetrics().webVitals).toMatchObject({
      ttfb: 77,
      fcp: 88,
      lcp: null,
      fid: null,
      cls: null,
      inp: null,
    });
  });

  test("getEntriesByType throwing warns once and does not throw", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      performance.getEntriesByType = (() => {
        throw new Error("boom");
      }) as typeof performance.getEntriesByType;
      const mod = await freshMetrics("vitals-throw");
      mod.getMetricsCollector(); // lazy: initWebVitals runs here
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toBe("[Metrics] Failed to initialize Web Vitals:");
      expect(mod.getPerformanceMetrics().webVitals).toMatchObject({
        ttfb: null,
        fcp: null,
      });
    } finally {
      warn.mockRestore();
    }
  });

  test("observer constructor throwing keeps partial vitals and warns once", async () => {
    class ThrowingObserver {
      constructor() {
        throw new Error("no observers");
      }
    }
    (globalThis as Record<string, unknown>).PerformanceObserver = ThrowingObserver;
    (window as unknown as Record<string, unknown>).PerformanceObserver = ThrowingObserver;
    installEntries({
      navigation: [{ requestStart: 0, responseStart: 55 }],
      paint: [{ name: "first-contentful-paint", startTime: 66 }],
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const mod = await freshMetrics("vitals-observer-throw");
      mod.getMetricsCollector(); // lazy: initWebVitals runs here
      expect(warn).toHaveBeenCalledTimes(1);
      expect(mod.getPerformanceMetrics().webVitals).toMatchObject({
        ttfb: 55,
        fcp: 66,
      });
    } finally {
      warn.mockRestore();
    }
  });

  test("window undefined (SSR) -> constructor does not throw, vitals all null", async () => {
    const savedDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    try {
      delete (globalThis as Record<string, unknown>).window;
      expect(typeof window).toBe("undefined");
      const mod = await freshMetrics("vitals-ssr");
      expect(mod.getPerformanceMetrics().webVitals).toEqual({
        ttfb: null,
        fcp: null,
        lcp: null,
        fid: null,
        cls: null,
        inp: null,
      });
    } finally {
      if (savedDescriptor) Object.defineProperty(globalThis, "window", savedDescriptor);
    }
  });
});

// ---------------------------------------------------------------------------
// Module side effect: window.performanceMetrics in non-production
// ---------------------------------------------------------------------------

describe("dev exposure side effect", () => {
  const env = process.env as Record<string, string | undefined>;
  const savedNodeEnv = env.NODE_ENV;

  afterEach(() => {
    if (savedNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = savedNodeEnv;
    delete (window as unknown as Record<string, unknown>).performanceMetrics;
  });

  test("non-production import exposes window.performanceMetrics", async () => {
    delete (window as unknown as Record<string, unknown>).performanceMetrics;
    env.NODE_ENV = "development";
    const mod = await freshMetrics("expose-dev");
    expect((window as unknown as Record<string, unknown>).performanceMetrics).toBe(mod.getPerformanceMetrics);
  });

  test("production import does not expose window.performanceMetrics", async () => {
    delete (window as unknown as Record<string, unknown>).performanceMetrics;
    env.NODE_ENV = "production";
    await freshMetrics("expose-prod");
    expect((window as unknown as Record<string, unknown>).performanceMetrics).toBeUndefined();
  });
});
