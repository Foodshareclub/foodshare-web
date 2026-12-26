/**
 * Contract tests for the localization action envelope (src/app/actions/localization.ts).
 *
 * The coverage-gap analysis (25/36 actions test-referenced) flagged this module.
 * Its actual contract, pinned here:
 *
 *  - envelope: the action takes NO input and always resolves to
 *    { data: LocalizationAnalytics | null, error: string | null } — exactly two
 *    keys. Success carries data with error null; failures carry data null with
 *    the underlying message as a string.
 *  - RPC-first: supabase.rpc("get_localization_analytics", { time_window:
 *    "24 hours" }) is tried first; a successful RPC payload passes through
 *    UNWRAPPED (identity, no recomputation) and the fallback queries are never
 *    issued. An RPC error — or an RPC that succeeds with null data — degrades
 *    to the direct query, it does NOT surface as an error envelope.
 *  - fallback schema: translation_analytics is queried with select("*") and
 *    gte("timestamp", <ISO ~24h ago>); the same threshold string is reused for
 *    the translation_errors leg (select("locale")). Aggregates are computed
 *    from the raw rows: per-locale requests/avgResponseTime/cacheHitRate,
 *    totals, errorRate from the error rows, localeStats sorted by requests
 *    descending. Null response_time_ms counts as 0; null/false cached is not
 *    counted. Zero rows yield the zeroed envelope, never an error.
 *  - auth: there is NO in-action auth gate — createClient() is called once per
 *    invocation and the action never consults supabase.auth itself; enforcement
 *    lives downstream (RLS on the tables / the RPC function). The auth spy
 *    below fails if an in-action gate is ever added without a deliberate
 *    contract change. createClient() is called OUTSIDE the action's try block:
 *    a broken session (cookie corruption, plumbing failure) makes the action
 *    REJECT with that error — no envelope is produced.
 *  - error paths: a rejected RPC and a fallback-query failure both surface as
 *    { data: null, error: <message> }; a non-Error throw becomes
 *    "Failed to fetch analytics"; a failing translation_errors leg is absorbed
 *    (errors zeroed, errorRate 0) and still yields the success envelope.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

// Mirrors of the action's exported interfaces (kept local so the test does not
// depend on the 'use server' module's type re-exports).
interface LocaleStat {
  locale: string;
  requests: number;
  avgResponseTime: number;
  cacheHitRate: number;
  errors: number;
}

interface Analytics {
  totalRequests: number;
  avgResponseTime: number;
  cacheHitRate: number;
  errorRate: number;
  localeStats: LocaleStat[];
}

interface RawRow {
  locale: string;
  response_time_ms: number | null;
  cached: boolean | null;
}

interface ErrRow {
  locale: string;
}

interface FakeResult {
  data: unknown;
  error: { message: string } | null;
}

interface TableQueryRecord {
  table: string;
  select: string;
  gte: Array<[string, unknown]>;
}

const state = {
  createClientCalls: 0,
  createClientThrows: null as Error | null,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcResult: { data: null, error: null } as FakeResult,
  rpcThrows: null as { value: unknown } | null,
  tableQueries: [] as TableQueryRecord[],
  tableResults: {} as Record<string, FakeResult>,
  authTouched: false,
};

mock.module("@/lib/supabase/server", () => ({
  createClient: async () => {
    state.createClientCalls += 1;
    if (state.createClientThrows) {
      throw state.createClientThrows;
    }
    return {
      // Auth spy: the action must never consult a session itself. If an
      // in-action auth gate is ever added, this flips and the auth tests fail.
      auth: {
        getUser: () => {
          state.authTouched = true;
          return Promise.resolve({ data: { user: null }, error: null });
        },
      },
      rpc: (fn: string, args: Record<string, unknown>) => {
        state.rpcCalls.push({ fn, args });
        if (state.rpcThrows) {
          return Promise.reject(state.rpcThrows.value);
        }
        return Promise.resolve(state.rpcResult);
      },
      from: (table: string) => {
        const record: TableQueryRecord = { table, select: "", gte: [] };
        state.tableQueries.push(record);
        const builder = {
          select: (cols: string) => {
            record.select = cols;
            return builder;
          },
          gte: (col: string, val: unknown) => {
            record.gte.push([col, val]);
            return builder;
          },
          then: (
            resolve: (v: FakeResult) => void,
            reject: (e: unknown) => void,
          ) => {
            Promise.resolve(
              state.tableResults[table] ?? { data: null, error: null },
            ).then(resolve, reject);
          },
        };
        return builder;
      },
    };
  },
}));

const { getLocalizationAnalytics } = await import("@/app/actions/localization");

const rows: RawRow[] = [
  { locale: "en", response_time_ms: 100, cached: true },
  { locale: "en", response_time_ms: 300, cached: false },
  { locale: "de", response_time_ms: 50, cached: true },
  { locale: "fr", response_time_ms: null, cached: null },
];

const errorRows: ErrRow[] = [{ locale: "en" }, { locale: "en" }];

function seedFallback(
  analytics: unknown = rows,
  errors: unknown = errorRows,
): void {
  state.tableResults = {
    translation_analytics: { data: analytics, error: null },
    translation_errors: { data: errors, error: null },
  };
}

beforeEach(() => {
  state.createClientCalls = 0;
  state.createClientThrows = null;
  state.rpcCalls = [];
  state.rpcResult = { data: null, error: null };
  state.rpcThrows = null;
  state.tableQueries = [];
  state.tableResults = {};
  state.authTouched = false;
});

describe("localization — envelope (exact {data, error} shape, RPC-first pass-through)", () => {
  it("resolves to exactly the keys data and error", async () => {
    state.rpcResult = {
      data: { totalRequests: 1 } as unknown as Analytics,
      error: null,
    };
    const result = await getLocalizationAnalytics();
    expect(Object.keys(result)).toEqual(["data", "error"]);
  });

  it("calls the RPC with the exact function name and 24h window, and passes a successful payload through unwrapped", async () => {
    const rpcPayload: Analytics = {
      totalRequests: 42,
      avgResponseTime: 7.5,
      cacheHitRate: 90,
      errorRate: 1,
      localeStats: [],
    };
    state.rpcResult = { data: rpcPayload, error: null };
    const result = await getLocalizationAnalytics();
    expect(state.rpcCalls).toEqual([
      { fn: "get_localization_analytics", args: { time_window: "24 hours" } },
    ]);
    expect(result.data).toBe(rpcPayload);
    expect(result.error).toBeNull();
    // The fallback legs are never issued when the RPC succeeds.
    expect(state.tableQueries).toHaveLength(0);
  });
});

describe("localization — fallback schema (direct-query aggregation)", () => {
  it("computes the aggregate envelope from raw rows and queries both tables with the 24h threshold", async () => {
    state.rpcResult = { data: null, error: { message: "function not found" } };
    seedFallback();
    const before = Date.now();
    const result = await getLocalizationAnalytics();
    const after = Date.now();

    expect(result.error).toBeNull();
    const data = result.data as Analytics;
    expect(data.totalRequests).toBe(4);
    // en: (100+300)/2 = 200 avg, 1/2 cached = 50%; de: 50 avg, 100% cached; fr: null -> 0.
    expect(data.avgResponseTime).toBe(112.5);
    expect(data.cacheHitRate).toBe(50);
    expect(data.errorRate).toBe(50);
    expect(data.localeStats).toEqual([
      {
        locale: "en",
        requests: 2,
        avgResponseTime: 200,
        cacheHitRate: 50,
        errors: 2,
      },
      {
        locale: "de",
        requests: 1,
        avgResponseTime: 50,
        cacheHitRate: 100,
        errors: 0,
      },
      {
        locale: "fr",
        requests: 1,
        avgResponseTime: 0,
        cacheHitRate: 0,
        errors: 0,
      },
    ]);

    expect(state.tableQueries.map((q) => q.table)).toEqual([
      "translation_analytics",
      "translation_errors",
    ]);
    expect(state.tableQueries[0].select).toBe("*");
    expect(state.tableQueries[1].select).toBe("locale");
    for (const query of state.tableQueries) {
      expect(query.gte).toHaveLength(1);
      const [col, val] = query.gte[0];
      expect(col).toBe("timestamp");
      const ts = Date.parse(val as string);
      expect(Number.isNaN(ts)).toBe(false);
      // Both legs share ONE threshold string, ~24h before the call.
      expect(ts).toBeGreaterThanOrEqual(before - 24 * 60 * 60 * 1000 - 5000);
      expect(ts).toBeLessThanOrEqual(after - 24 * 60 * 60 * 1000 + 5000);
    }
    expect(state.tableQueries[0].gte[0][1]).toBe(
      state.tableQueries[1].gte[0][1],
    );
  });

  it("degrades an RPC error to the fallback query instead of surfacing an error envelope", async () => {
    state.rpcResult = {
      data: null,
      error: { message: "function get_localization_analytics does not exist" },
    };
    seedFallback();
    const result = await getLocalizationAnalytics();
    expect(result.error).toBeNull();
    expect((result.data as Analytics).totalRequests).toBe(4);
    expect(state.tableQueries).toHaveLength(2);
  });

  it("degrades an RPC that succeeds with null data to the fallback query", async () => {
    state.rpcResult = { data: null, error: null };
    seedFallback();
    const result = await getLocalizationAnalytics();
    expect(result.error).toBeNull();
    expect((result.data as Analytics).totalRequests).toBe(4);
  });

  it("yields the zeroed envelope for zero rows, never an error", async () => {
    state.rpcResult = { data: null, error: { message: "no rpc" } };
    seedFallback([], []);
    const result = await getLocalizationAnalytics();
    expect(result.error).toBeNull();
    expect(result.data).toEqual({
      totalRequests: 0,
      avgResponseTime: 0,
      cacheHitRate: 0,
      errorRate: 0,
      localeStats: [],
    });
  });
});

describe("localization — error paths (malformed/downstream failures -> error envelope)", () => {
  it("surfaces a fallback-query failure as { data: null, error: <message> } and never queries the errors leg", async () => {
    state.rpcResult = { data: null, error: { message: "rpc down" } };
    state.tableResults = {
      translation_analytics: {
        data: null,
        error: { message: "permission denied for table translation_analytics" },
      },
    };
    const result = await getLocalizationAnalytics();
    expect(result).toEqual({
      data: null,
      error: "permission denied for table translation_analytics",
    });
    expect(state.tableQueries.map((q) => q.table)).toEqual([
      "translation_analytics",
    ]);
  });

  it("catches a rejected RPC into the error envelope with the thrown message", async () => {
    state.rpcThrows = { value: new Error("rpc plumbing exploded") };
    const result = await getLocalizationAnalytics();
    expect(result).toEqual({ data: null, error: "rpc plumbing exploded" });
    expect(state.tableQueries).toHaveLength(0);
  });

  it("maps a non-Error throw to the generic 'Failed to fetch analytics' message", async () => {
    state.rpcThrows = { value: "string failure" };
    const result = await getLocalizationAnalytics();
    expect(result).toEqual({ data: null, error: "Failed to fetch analytics" });
  });

  it("absorbs a failing translation_errors leg: errors zeroed, errorRate 0, success envelope kept", async () => {
    state.rpcResult = { data: null, error: { message: "rpc down" } };
    state.tableResults = {
      translation_analytics: { data: rows, error: null },
      translation_errors: {
        data: null,
        error: { message: "errors table down" },
      },
    };
    const result = await getLocalizationAnalytics();
    expect(result.error).toBeNull();
    const data = result.data as Analytics;
    expect(data.totalRequests).toBe(4);
    expect(data.errorRate).toBe(0);
    expect(data.localeStats.every((stat) => stat.errors === 0)).toBe(true);
  });
});

describe("localization — auth (no in-action gate; session plumbing failures reject without an envelope)", () => {
  it("creates the session-bound client exactly once per invocation and never consults supabase.auth", async () => {
    state.rpcResult = {
      data: { totalRequests: 0 } as unknown as Analytics,
      error: null,
    };
    await getLocalizationAnalytics();
    expect(state.createClientCalls).toBe(1);

    state.rpcResult = { data: null, error: { message: "rpc down" } };
    seedFallback();
    await getLocalizationAnalytics();
    expect(state.createClientCalls).toBe(2);

    expect(state.authTouched).toBe(false);
  });

  it("rejects with the plumbing error when createClient throws — no envelope is produced", async () => {
    state.createClientThrows = new Error("cookie corrupted");
    await expect(getLocalizationAnalytics()).rejects.toThrow(
      "cookie corrupted",
    );
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.tableQueries).toHaveLength(0);
  });
});
