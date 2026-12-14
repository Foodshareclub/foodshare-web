/**
 * Rate limiter hardening tests.
 *
 * These exercise the real limiter, unlike `rate-limit.test.ts`, which pins a
 * parallel implementation. Three properties matter:
 *  - key generation uses the validated client-IP helper, so a forged first
 *    X-Forwarded-For hop cannot choose its rate-limit bucket;
 *  - a distributed-store failure falls back to the local window instead of
 *    allowing every request;
 *  - a malformed verdict is treated as a failure, not as an allow.
 */

import { assertEquals } from "@std/assert";
import {
  checkDistributedRateLimit,
  checkMemoryRateLimit,
  keyByIp,
  type RateLimitConfig,
  type RateLimitRpc,
} from "../_shared/rate-limiter.ts";
import { getRateLimitKey } from "../_shared/handler/rate-limit.ts";
import type { HandlerContext } from "../_shared/handler/types.ts";

function request(headers: Record<string, string>): Request {
  return new Request("https://api.example.test", { headers });
}

function uniqueKey(label: string): string {
  return `${label}-${crypto.randomUUID()}`;
}

const CONFIG: RateLimitConfig = {
  limit: 2,
  windowMs: 60_000,
  distributed: true,
  keyPrefix: "test-rate-limit-hardening",
};

Deno.test("rate limiter: handler IP keys ignore a forged first X-Forwarded-For hop", () => {
  const req = request({ "x-forwarded-for": "1.2.3.4, 198.51.100.7" });
  const ctx = {
    request: req,
    userId: null,
    headers: req.headers,
  } as unknown as HandlerContext;

  assertEquals(getRateLimitKey(ctx, "ip", "svc"), "ip:198.51.100.7:svc");
});

Deno.test("rate limiter: shared IP keys use the validated helper", () => {
  assertEquals(
    keyByIp(request({ "x-forwarded-for": "1.2.3.4, 198.51.100.7" })),
    "ip:198.51.100.7",
  );
  assertEquals(
    keyByIp(
      request({
        "x-forwarded-for": "1.2.3.4",
        "x-real-ip": "203.0.113.5",
      }),
    ),
    "ip:203.0.113.5",
  );
});

Deno.test("distributed limiter: a missing verdict falls back to the local window", async () => {
  const key = uniqueKey("missing");
  const rpc: RateLimitRpc = () => Promise.resolve({ data: null, error: null });

  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, true);
  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, true);
  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, false);
});

Deno.test("distributed limiter: a malformed verdict falls back to the local window", async () => {
  const key = uniqueKey("malformed");
  const rpc: RateLimitRpc = () =>
    Promise.resolve({
      data: {
        allowed: "yes",
        remaining: 1,
        reset_at: Date.now(),
        retry_after_ms: 0,
      },
      error: null,
    });

  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, true);
  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, true);
  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, false);
});

Deno.test("distributed limiter: an RPC error falls back to the local window", async () => {
  const key = uniqueKey("error");
  const rpc: RateLimitRpc = () => Promise.reject(new Error("database unavailable"));

  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, true);
  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, true);
  assertEquals((await checkDistributedRateLimit(key, CONFIG, rpc)).allowed, false);
});

Deno.test("in-memory limiter: a burst of unique keys stays bounded", () => {
  const config = {
    limit: 5,
    windowMs: 60_000,
    keyPrefix: `cap-${crypto.randomUUID()}`,
  };

  for (let i = 0; i < 10_100; i++) {
    checkMemoryRateLimit(`key-${i}`, config);
  }

  // The oldest key was evicted, so this starts a fresh window rather than
  // counting a second request against a map that grew without a limit.
  assertEquals(checkMemoryRateLimit("key-0", config).remaining, 4);
});

Deno.test("distributed limiter: a blocked verdict is still enforced", async () => {
  const verdict = {
    allowed: false,
    remaining: 0,
    reset_at: Date.now() + 1_000,
    retry_after_ms: 1_000,
  };
  const rpc: RateLimitRpc = () => Promise.resolve({ data: verdict, error: null });

  const result = await checkDistributedRateLimit(uniqueKey("blocked"), CONFIG, rpc);

  assertEquals(result.allowed, false);
  assertEquals(result.remaining, 0);
  assertEquals(result.retryAfterMs, 1_000);
});
