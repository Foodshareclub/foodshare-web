/**
 * Notification stats count in PostgreSQL, not in memory.
 *
 * The public `/stats` route used to download every delivery row in the last
 * 24 hours just to read `data.length`, and the admin dashboard downloaded the
 * same rows to filter statuses in JavaScript. Both must use `head: true` with
 * an exact count and return no row payload.
 */

import { assertEquals } from "@std/assert";
import { handleDashboard, handleStats } from "../api-v1-notifications/lib/handlers/index.ts";
import type { NotificationContext } from "../api-v1-notifications/lib/types.ts";

interface QueryCall {
  table: string;
  head?: boolean;
  count?: string;
  gte?: [string, unknown];
  eqs: Array<[string, unknown]>;
}

function fakeClient(counts: number[]): {
  client: NotificationContext["supabase"];
  calls: QueryCall[];
} {
  let nextCount = 0;
  const calls: QueryCall[] = [];

  const from = (table: string) => {
    const call: QueryCall = { table, eqs: [] };
    calls.push(call);

    const builder = {
      select: (_columns: string, options?: { count?: string; head?: boolean }) => {
        call.head = options?.head;
        call.count = options?.count;
        return builder;
      },
      gte: (column: string, value: unknown) => {
        call.gte = [column, value];
        return builder;
      },
      eq: (column: string, value: unknown) => {
        call.eqs.push([column, value]);
        return builder;
      },
      then: (
        resolve: (value: unknown) => unknown,
        reject: (reason: unknown) => unknown,
      ) =>
        Promise.resolve({
          count: counts[nextCount++],
          error: null,
          data: null,
        }).then(resolve, reject),
    };

    return builder;
  };

  return {
    client: { from } as unknown as NotificationContext["supabase"],
    calls,
  };
}

Deno.test("notification stats: exact count without row payload", async () => {
  const { client, calls } = fakeClient([42]);
  const result = await handleStats({ supabase: client } as NotificationContext);

  assertEquals(result.success, true);
  assertEquals(result.data, { last24Hours: { total: 42 } });
  assertEquals(calls.length, 1);
  assertEquals(calls[0].head, true);
  assertEquals(calls[0].count, "exact");
  assertEquals(calls[0].gte?.[0], "created_at");
});

Deno.test("notification dashboard: three parallel head counts, no rows", async () => {
  const { client, calls } = fakeClient([100, 90, 10]);
  const result = await handleDashboard({ supabase: client } as NotificationContext);

  assertEquals(result.success, true);
  assertEquals(result.data, {
    period: "24h",
    total: 100,
    delivered: 90,
    failed: 10,
  });
  assertEquals(calls.length, 3);
  assertEquals(calls.every((call) => call.head === true), true);
  assertEquals(calls.every((call) => call.count === "exact"), true);
  assertEquals(
    calls.map((call) => call.eqs.find(([column]) => column === "status")?.[1] ?? null),
    [null, "delivered", "failed"],
  );
});
