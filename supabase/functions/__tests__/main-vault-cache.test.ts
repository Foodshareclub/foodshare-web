import { assertEquals } from "@std/assert";
import { createVaultSecretCache, type VaultSecretsSnapshot } from "../main/vault-cache.ts";

function scriptedLoader(steps: (() => VaultSecretsSnapshot | Error)[]) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    load: async (): Promise<VaultSecretsSnapshot> => {
      const step = steps[Math.min(calls, steps.length - 1)];
      calls++;
      const result = step();
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const ok = (entries: [string, string][], unreadable = 0) => () => ({ entries, unreadable });

Deno.test("a successful snapshot is served until its ttl expires", async () => {
  let clock = 0;
  const loader = scriptedLoader([
    ok([["A", "1"]]),
    ok([["A", "2"]]),
  ]);
  const cache = createVaultSecretCache({
    load: loader.load,
    ttlMs: 1000,
    now: () => clock,
  });

  assertEquals(await cache.get(), [["A", "1"]]);
  clock = 999;
  assertEquals(await cache.get(), [["A", "1"]]);
  assertEquals(loader.calls, 1);

  clock = 1000;
  assertEquals(await cache.get(), [["A", "2"]]);
  assertEquals(loader.calls, 2);
});

Deno.test("a failed refresh keeps the last known secrets and backs off before retrying", async () => {
  let clock = 0;
  const loader = scriptedLoader([
    ok([["A", "1"], ["B", "2"]]),
    () => new Error("vault unavailable"),
    ok([["A", "3"], ["B", "4"]]),
  ]);
  const failures: unknown[] = [];
  const cache = createVaultSecretCache({
    load: loader.load,
    ttlMs: 1000,
    failureBackoffMs: 30_000,
    now: () => clock,
    onFailure: (error) => failures.push(error),
  });

  assertEquals(await cache.get(), [["A", "1"], ["B", "2"]]);

  clock = 1000;
  assertEquals(await cache.get(), [["A", "1"], ["B", "2"]]);
  assertEquals(loader.calls, 2);
  assertEquals(failures.length, 1);

  // Every request inside the backoff is served from memory without waiting on
  // another five-second Vault attempt.
  clock = 30_999;
  assertEquals(await cache.get(), [["A", "1"], ["B", "2"]]);
  assertEquals(await cache.get(), [["A", "1"], ["B", "2"]]);
  assertEquals(loader.calls, 2);

  clock = 31_000;
  assertEquals(await cache.get(), [["A", "3"], ["B", "4"]]);
  assertEquals(loader.calls, 3);
});

Deno.test("a total read failure is not an empty success", async () => {
  let clock = 0;
  const loader = scriptedLoader([
    ok([["A", "1"]]),
    ok([], 12),
    ok([["A", "2"]]),
  ]);
  const cache = createVaultSecretCache({
    load: loader.load,
    ttlMs: 1000,
    failureBackoffMs: 1000,
    now: () => clock,
  });

  assertEquals(await cache.get(), [["A", "1"]]);
  clock = 1000;
  assertEquals(await cache.get(), [["A", "1"]]);
  assertEquals(loader.calls, 2);

  clock = 2000;
  assertEquals(await cache.get(), [["A", "2"]]);
  assertEquals(loader.calls, 3);
});

Deno.test("a partial read merges over the previous snapshot", async () => {
  let clock = 0;
  const loader = scriptedLoader([
    ok([["A", "1"], ["B", "2"]]),
    ok([["B", "3"]], 1),
  ]);
  const cache = createVaultSecretCache({
    load: loader.load,
    ttlMs: 1000,
    now: () => clock,
  });

  assertEquals(await cache.get(), [["A", "1"], ["B", "2"]]);
  clock = 1000;
  assertEquals(await cache.get(), [["A", "1"], ["B", "3"]]);
});

Deno.test("concurrent requests share one refresh", async () => {
  let resolveLoad: ((snapshot: VaultSecretsSnapshot) => void) | undefined;
  let calls = 0;
  const cache = createVaultSecretCache({
    load: () => {
      calls++;
      return new Promise<VaultSecretsSnapshot>((resolve) => {
        resolveLoad = resolve;
      });
    },
    ttlMs: 1000,
    now: () => 0,
  });

  const first = cache.get();
  const second = cache.get();
  assertEquals(calls, 1);

  resolveLoad?.({ entries: [["A", "1"]], unreadable: 0 });
  assertEquals(await first, [["A", "1"]]);
  assertEquals(await second, [["A", "1"]]);
  assertEquals(calls, 1);
});

Deno.test("a throwing failure reporter cannot break the fallback", async () => {
  const cache = createVaultSecretCache({
    load: async () => {
      throw new Error("vault unavailable");
    },
    ttlMs: 1000,
    now: () => 0,
    onFailure: () => {
      throw new Error("logger exploded");
    },
  });

  assertEquals(await cache.get(), []);
});

Deno.test("an empty successful read clears the snapshot, unlike a total failure", async () => {
  let clock = 0;
  const loader = scriptedLoader([ok([["A", "1"]]), ok([], 0)]);
  const cache = createVaultSecretCache({
    load: loader.load,
    ttlMs: 1000,
    now: () => clock,
  });

  assertEquals(await cache.get(), [["A", "1"]]);
  clock = 1000;
  assertEquals(await cache.get(), []);
  assertEquals(loader.calls, 2);
});

Deno.test("the default clock reads Date.now at call time", async () => {
  const realNow = Date.now;
  try {
    let calls = 0;
    const cache = createVaultSecretCache({
      load: async () => {
        calls++;
        return { entries: [["A", String(calls)]], unreadable: 0 };
      },
      ttlMs: 1000,
    });

    assertEquals(await cache.get(), [["A", "1"]]);
    const later = realNow() + 2000;
    Date.now = () => later;
    assertEquals(await cache.get(), [["A", "2"]]);
    assertEquals(calls, 2);
  } finally {
    Date.now = realNow;
  }
});

Deno.test("a cold failure reports once and does not hold later requests", async () => {
  let calls = 0;
  let clock = 0;
  const failures: unknown[] = [];
  const cache = createVaultSecretCache({
    load: async () => {
      calls++;
      throw new Error("vault unavailable");
    },
    ttlMs: 1000,
    failureBackoffMs: 30_000,
    now: () => clock,
    onFailure: (error) => failures.push(error),
  });

  assertEquals(await cache.get(), []);
  assertEquals(calls, 1);
  assertEquals(failures.length, 1);

  clock = 29_999;
  for (let i = 0; i < 10; i++) {
    assertEquals(await cache.get(), []);
  }
  assertEquals(calls, 1);
  assertEquals(failures.length, 1);
});
