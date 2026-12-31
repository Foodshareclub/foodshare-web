/**
 * Production error reporter — unit tests (t_1b42e4ff).
 *
 * Pins the queueing/batching contract of `production-reporter.ts`: report
 * shape, breadcrumb cap, queue-full and fatal immediate flush, endpoint
 * delivery with retry-then-local-fallback, the 50-entry local trim, and the
 * statistics/export surface.
 *
 * Scope note: the card also named "redaction of secrets in payloads" and
 * "dedup". Neither exists anywhere in the reporter (no redaction or dedup
 * code path in production-reporter.ts, and no redaction in the logger it
 * uses) — there is nothing to test there. Adding either would be a product
 * change, which this card defers to a separate filing per its acceptance.
 *
 * The singleton is constructed under NODE_ENV=test, so the production-only
 * wiring (auto-flush interval, beforeunload sendBeacon) is not started; the
 * delivery paths below exercise the same queue through the public API.
 */

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

const loggerStub = {
  debug: mock(() => {}),
  error: mock(() => {}),
  info: mock(() => {}),
  success: mock(() => {}),
  warn: mock(() => {}),
};

mock.module("@/lib/logger", () => ({
  createLogger: () => loggerStub,
}));

const { productionErrorReporter: reporter } = await import("@/lib/errors/production-reporter");

const ENDPOINT = "https://errors.example.test/ingest";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;

function okResponse(): Response {
  return new Response(null, { status: 200, statusText: "OK" });
}

function failResponse(): Response {
  return new Response(null, { status: 500, statusText: "Server Error" });
}

/** Collapse the fire-and-forget flush() microtasks reportError kicks off. */
function tick(): Promise<void> {
  return new Promise((resolve) => originalSetTimeout(resolve, 0));
}

/** Make delay() inside the retry loop resolve immediately. */
function instantTimers(): void {
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, _ms?: number, ...rest: unknown[]) =>
    originalSetTimeout(fn, 0, ...rest)) as typeof globalThis.setTimeout;
}

beforeEach(async () => {
  delete process.env.NEXT_PUBLIC_ERROR_REPORTING_ENDPOINT;
  // Drain any queue left by a previous test into local storage, then wipe.
  await reporter.flush();
  localStorage.clear();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  delete process.env.NEXT_PUBLIC_ERROR_REPORTING_ENDPOINT;
});

describe("report shape", () => {
  test("queues a fully-populated report", () => {
    reporter.reportError(new Error("boom"), "warn", { a: 1 });

    const exported = JSON.parse(reporter.exportErrors()) as {
      queued: Array<Record<string, unknown>>;
    };
    expect(exported.queued).toHaveLength(1);
    const report = exported.queued[0]!;
    expect(String(report.id)).toMatch(/^err_\d+_[a-z0-9]+$/);
    expect(Number.isNaN(Date.parse(String(report.timestamp)))).toBe(false);
    expect(report.message).toBe("boom");
    expect(String(report.stack)).toContain("boom");
    expect(report.level).toBe("warn");
    expect(report.context).toEqual({ a: 1 });
    expect(report.userAgent).toBe(navigator.userAgent);
    expect(report.url).toBe(window.location.href);
    expect(report.deployment).toEqual({
      env: "test",
      version: "3.0.0",
      commit: process.env.NEXT_PUBLIC_GIT_COMMIT_SHA,
    });
    expect(Array.isArray(report.breadcrumbs)).toBe(true);
  });

  test("every report gets a unique id", () => {
    reporter.reportError(new Error("one"));
    reporter.reportError(new Error("two"));

    const exported = JSON.parse(reporter.exportErrors()) as { queued: Array<{ id: string }> };
    expect(exported.queued).toHaveLength(2);
    expect(exported.queued[0]!.id).not.toBe(exported.queued[1]!.id);
  });

  test("exposes the singleton on window for debugging", () => {
    expect((window as unknown as Record<string, unknown>).__errorReporter).toBe(reporter);
  });
});

describe("breadcrumbs", () => {
  test("caps at the last 50", () => {
    for (let i = 0; i < 60; i++) {
      reporter.addBreadcrumb("user", `step ${i}`);
    }
    expect(reporter.getStatistics().breadcrumbs).toBe(50);
  });
});

describe("batching", () => {
  test("flushes to local storage automatically when the queue reaches 20", async () => {
    for (let i = 0; i < 19; i++) {
      reporter.reportError(new Error(`batch ${i}`));
    }
    expect(reporter.getStatistics().queued).toBe(19);
    expect(reporter.getStatistics().stored).toBe(0);

    reporter.reportError(new Error("batch 19"));
    await tick();

    const stats = reporter.getStatistics();
    expect(stats.queued).toBe(0);
    expect(stats.stored).toBe(20);
  });

  test("a fatal error flushes immediately", async () => {
    reporter.reportError(new Error("fatal one"), "fatal");
    await tick();

    const stats = reporter.getStatistics();
    expect(stats.queued).toBe(0);
    expect(stats.stored).toBe(1);
    expect(stats.byLevel.fatal).toBe(1);
  });

  test("POSTs the whole batch to the configured endpoint", async () => {
    process.env.NEXT_PUBLIC_ERROR_REPORTING_ENDPOINT = ENDPOINT;
    const fetchMock = mock(async () => okResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    reporter.reportError(new Error("net one"));
    reporter.reportError(new Error("net two"));
    await reporter.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    const body = JSON.parse(String(init.body)) as { errors: Array<{ message: string }> };
    expect(body.errors.map((e) => e.message)).toEqual(["net one", "net two"]);

    const stats = reporter.getStatistics();
    expect(stats.queued).toBe(0);
    expect(stats.stored).toBe(0);
  });
});

describe("delivery failure handling", () => {
  test("retries a failing endpoint 3 times, then stores locally and re-queues", async () => {
    process.env.NEXT_PUBLIC_ERROR_REPORTING_ENDPOINT = ENDPOINT;
    const fetchMock = mock(async () => failResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    instantTimers();

    reporter.reportError(new Error("retry me"));
    await reporter.flush();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const stats = reporter.getStatistics();
    // storeLocally ran after the retries, and flush() re-queued the batch.
    expect(stats.stored).toBe(1);
    expect(stats.queued).toBe(1);
  });

  test("a transient failure followed by success is not stored locally", async () => {
    process.env.NEXT_PUBLIC_ERROR_REPORTING_ENDPOINT = ENDPOINT;
    let calls = 0;
    const fetchMock = mock(async () => {
      calls += 1;
      return calls === 1 ? failResponse() : okResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    instantTimers();

    reporter.reportError(new Error("flaky"));
    await reporter.flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const stats = reporter.getStatistics();
    expect(stats.stored).toBe(0);
    expect(stats.queued).toBe(0);
  });
});

describe("local storage fallback", () => {
  test("trims the store to the last 50 entries", async () => {
    const seed = Array.from({ length: 55 }, (_, i) => ({ id: `old-${i}`, message: `old ${i}` }));
    localStorage.setItem("error_reports", JSON.stringify(seed));

    for (let i = 0; i < 10; i++) {
      reporter.reportError(new Error(`fresh ${i}`));
    }
    await reporter.flush();

    const stored = reporter.getStoredErrors();
    expect(stored).toHaveLength(50);
    expect((stored[stored.length - 1] as { message: string }).message).toBe("fresh 9");
  });

  test("getStoredErrors returns [] on corrupted storage", () => {
    localStorage.setItem("error_reports", "{not json");
    expect(reporter.getStoredErrors()).toEqual([]);
  });

  test("clearStoredErrors removes the store", () => {
    localStorage.setItem("error_reports", "[]");
    reporter.clearStoredErrors();
    expect(localStorage.getItem("error_reports")).toBeNull();
  });
});

describe("statistics and export", () => {
  test("counts totals by level across stored and queued", async () => {
    localStorage.setItem("error_reports", JSON.stringify([{ id: "stored-1", level: "warn" }]));
    reporter.reportError(new Error("err one"));
    reporter.reportError(new Error("warn two"), "warn");
    reporter.reportError(new Error("fatal three"), "fatal");
    await tick();

    const stats = reporter.getStatistics();
    // The fatal flush drained the whole queue into local storage.
    expect(stats.total).toBe(4);
    expect(stats.stored).toBe(4);
    expect(stats.queued).toBe(0);
    expect(stats.byLevel).toEqual({ error: 1, warn: 2, fatal: 1 });
  });

  test("exportErrors includes stored, queued and breadcrumbs", () => {
    localStorage.setItem("error_reports", JSON.stringify([{ id: "s1" }]));
    reporter.reportError(new Error("exported"));

    const exported = JSON.parse(reporter.exportErrors()) as Record<string, unknown>;
    expect(Array.isArray(exported.stored)).toBe(true);
    expect(Array.isArray(exported.queued)).toBe(true);
    expect(Array.isArray(exported.breadcrumbs)).toBe(true);
    expect(exported.stored as unknown[]).toHaveLength(1);
  });
});

describe("destroy", () => {
  test("flushes the remaining queue", async () => {
    reporter.reportError(new Error("destroyed"));
    reporter.destroy();
    await tick();
    expect(reporter.getStatistics().queued).toBe(0);
    expect(reporter.getStatistics().stored).toBe(1);
  });
});
