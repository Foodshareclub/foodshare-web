/**
 * AI budget guardrails — enforcement points (card t_06350342, design doc
 * t_ea237122 rev 2 §5 items 2-5, 7).
 *
 * Pins:
 *  - /chat: maxTokens clamp at the provider, model allowlist rejection,
 *    over-budget 429 with ZERO provider calls (stub fetch asserts);
 *  - imageVerify: over user cap → 429 with zero provider calls;
 *  - textToImage: prompt cap + FLUX.1-schnell allowlist + cover_generate
 *    budget gate (F4 decoupling);
 *  - cover-search budget gate (§5.4 a-d): the free Wikimedia search is
 *    never gated, a search HIT under exhausted budget consumes nothing,
 *    and the S6 default wiring degrades to the title-card floor instead
 *    of a 429;
 *  - alerts battery: checkAiBudgets emits at a seeded 80% counter,
 *    critical + degrade-flag flip at 100%;
 *  - enrich queue: empty queues and lost claims never consume cloud budget.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { EnrichCloudBudgetExhausted, reserveEnrichCloudRequest } from "../_shared/ai-budget.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { AppError, ValidationError } from "../_shared/errors.ts";
import type { createHealthHandler } from "../_shared/health-handler.ts";
import { resetSupabaseClient } from "../_shared/supabase.ts";
import { createRouteHandlers } from "../api-v1-ai/lib/handlers.ts";
import type { PostBody } from "../api-v1-ai/lib/schemas.ts";
import { processEnrichQueue } from "../api-v1-ai/lib/providers/enrich-queue.ts";
import { checkAiBudgets } from "../api-v1-alerts/lib/checks.ts";
import type { AlertThresholds } from "../api-v1-alerts/lib/types.ts";
import { renderTitleCard } from "../api-v1-images/lib/cover-title-card.ts";
import { createListingCover } from "../api-v1-products/lib/listing-cover.ts";

const USER = "11111111-1111-1111-1111-111111111111";
const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

const health = (() => Promise.resolve(new Response("healthy"))) as ReturnType<
  typeof createHealthHandler
>;
const handlers = createRouteHandlers(health);

Deno.test("enrichment denies cloud reservations without a budget service client", async () => {
  const keyName = "SUPABASE_SERVICE_ROLE_KEY";
  const originalKey = Deno.env.get(keyName);
  Deno.env.delete(keyName);
  resetSupabaseClient();
  try {
    await assertRejects(() => reserveEnrichCloudRequest(), EnrichCloudBudgetExhausted);
  } finally {
    if (originalKey !== undefined) Deno.env.set(keyName, originalKey);
    resetSupabaseClient();
  }
});

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

/** Service-role seam: consume_ai_budget verdict + ai_usage_log sink. */
function budgetClient(
  verdict: boolean,
  calls: Array<Record<string, unknown>> = [],
  inserts: Array<Record<string, unknown>> = [],
  // deno-lint-ignore no-explicit-any
): any {
  return {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, ...args });
      return Promise.resolve({ data: verdict, error: null });
    },
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        inserts.push({ table, ...row });
        return Promise.resolve({ error: null });
      },
    }),
  };
}

/** Fetch recorder — asserts ZERO provider calls where a gate must fire. */
function stubFetch(
  response: { ok: boolean; body: unknown } = { ok: true, body: {} },
): { calls: string[]; bodies: string[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: string[] = [];
  const bodies: string[] = [];
  (globalThis as { fetch: unknown }).fetch = (
    input: unknown,
    init?: { body?: string },
  ) => {
    calls.push(String(input));
    bodies.push(init?.body ?? "");
    return Promise.resolve({
      ok: response.ok,
      status: response.ok ? 200 : 500,
      json: () => Promise.resolve(response.body),
    });
  };
  return {
    calls,
    bodies,
    restore: () => {
      (globalThis as { fetch: unknown }).fetch = original;
    },
  };
}

function postCtx(
  subPath: string,
  body: Record<string, unknown>,
  // deno-lint-ignore no-explicit-any
  rpcClient?: any,
): HandlerContext<PostBody> {
  return {
    request: new Request(
      `https://api.foodshare.club/functions/v1/api-v1-ai/${subPath}`,
      { method: "POST" },
    ),
    body,
    userId: USER,
    rpcClient,
    supabase: {},
    ctx: { requestId: "test-budget" },
  } as unknown as HandlerContext<PostBody>;
}

function withGroqKey<T>(fn: () => Promise<T>): Promise<T> {
  const previous = Deno.env.get("GROQ_API_KEY");
  Deno.env.set("GROQ_API_KEY", "test-groq-key");
  return fn().finally(() => {
    if (previous === undefined) Deno.env.delete("GROQ_API_KEY");
    else Deno.env.set("GROQ_API_KEY", previous);
  });
}

// ---------------------------------------------------------------------------
// §5 item 2 — /chat clamp, allowlist, over-budget 429
// ---------------------------------------------------------------------------

Deno.test("chat: maxTokens 999999 is clamped to 2048 at the provider", async () => {
  await withGroqKey(async () => {
    const fetchStub = stubFetch({
      ok: true,
      body: {
        id: "chatcmpl-1",
        model: "llama-3.3-70b-versatile",
        choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
      },
    });
    const calls: Array<Record<string, unknown>> = [];
    const inserts: Array<Record<string, unknown>> = [];
    try {
      const res = await handlers.handlePost(
        postCtx("chat", {
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 999999,
        }, budgetClient(true, calls, inserts)),
      );
      assertEquals(res.status, 200);
      assertEquals(fetchStub.calls.length, 1);
      const sent = JSON.parse(fetchStub.bodies[0]) as Record<string, unknown>;
      assertEquals(sent.max_tokens, 2048); // clamped, not passed through
      assertEquals(sent.model, "llama-3.3-70b-versatile");
      // Budget consumed against the estimate, not the absurd request.
      assertEquals(calls.length, 1);
      assertEquals(calls[0].name, "consume_ai_budget");
      assertEquals(calls[0].p_feature, "chat");
      const amount = Number(calls[0].p_amount);
      assert(amount >= 2048 && amount <= 2200, `estimate ${amount} out of band`);
      // Actual usage logged after the provider responds (insert, not rpc).
      assertEquals(inserts.length, 1);
      assertEquals(inserts[0].amount, 12);
      assertEquals(inserts[0].provider, "groq");
    } finally {
      fetchStub.restore();
    }
  });
});

Deno.test("chat: non-allowlisted model is rejected before any spend", async () => {
  const fetchStub = stubFetch();
  const calls: Array<Record<string, unknown>> = [];
  try {
    await assertRejects(
      () =>
        handlers.handlePost(
          postCtx("chat", {
            messages: [{ role: "user", content: "hello" }],
            model: "llama-3.3-70b-instant-not-advertised",
          }, budgetClient(true, calls)),
        ),
      ValidationError,
    );
    assertEquals(fetchStub.calls.length, 0);
    assertEquals(calls.length, 0);
  } finally {
    fetchStub.restore();
  }
});

Deno.test("chat: over budget → 429 AI_BUDGET_EXCEEDED with zero provider calls", async () => {
  await withGroqKey(async () => {
    const fetchStub = stubFetch();
    const calls: Array<Record<string, unknown>> = [];
    try {
      const error = await assertRejects(
        () =>
          handlers.handlePost(
            postCtx("chat", {
              messages: [{ role: "user", content: "hello" }],
            }, budgetClient(false, calls)),
          ),
        AppError,
      );
      assertEquals((error as AppError).code, "AI_BUDGET_EXCEEDED");
      assertEquals((error as AppError).statusCode, 429);
      assertEquals(fetchStub.calls.length, 0);
      assertEquals(calls.length, 1);
      assertEquals(calls[0].name, "consume_ai_budget");
      assertEquals(calls[0].p_feature, "chat");
      assertEquals(calls[0].p_user, USER);
    } finally {
      fetchStub.restore();
    }
  });
});

// ---------------------------------------------------------------------------
// §5 item 3 — imageVerify over user cap
// ---------------------------------------------------------------------------

Deno.test("imageVerify: over user cap → 429 with zero provider calls", async () => {
  const fetchStub = stubFetch();
  const calls: Array<Record<string, unknown>> = [];
  try {
    const error = await assertRejects(
      () =>
        handlers.handlePost(
          postCtx("inference/imageVerify", {
            image_url: "https://example.com/photo.jpg",
            listing_name: "Corner Market",
          }, budgetClient(false, calls)),
        ),
      AppError,
    );
    assertEquals((error as AppError).code, "AI_BUDGET_EXCEEDED");
    assertEquals((error as AppError).statusCode, 429);
    assertEquals(fetchStub.calls.length, 0);
    assertEquals(calls[0].p_feature, "cover_verify");
  } finally {
    fetchStub.restore();
  }
});

// ---------------------------------------------------------------------------
// §5 item 4 support — textToImage F4 decoupling
// ---------------------------------------------------------------------------

Deno.test("textToImage: prompt over 500 chars is rejected", async () => {
  const calls: Array<Record<string, unknown>> = [];
  await assertRejects(
    () =>
      handlers.handlePost(
        postCtx("inference/textToImage", {
          inputs: "x".repeat(501),
        }, budgetClient(true, calls)),
      ),
    ValidationError,
  );
  assertEquals(calls.length, 0);
});

Deno.test("textToImage: non-allowlisted model is rejected", async () => {
  const calls: Array<Record<string, unknown>> = [];
  await assertRejects(
    () =>
      handlers.handlePost(
        postCtx("inference/textToImage", {
          inputs: "a basket of apples",
          model: "stabilityai/sd-xl",
        }, budgetClient(true, calls)),
      ),
    ValidationError,
  );
  assertEquals(calls.length, 0);
});

Deno.test("textToImage: over cover_generate budget → 429, zero provider calls", async () => {
  const fetchStub = stubFetch();
  const calls: Array<Record<string, unknown>> = [];
  try {
    const error = await assertRejects(
      () =>
        handlers.handlePost(
          postCtx("inference/textToImage", {
            inputs: "a basket of apples",
          }, budgetClient(false, calls)),
        ),
      AppError,
    );
    assertEquals((error as AppError).code, "AI_BUDGET_EXCEEDED");
    assertEquals(fetchStub.calls.length, 0);
    assertEquals(calls[0].p_feature, "cover_generate");
  } finally {
    fetchStub.restore();
  }
});

Deno.test("textToImage: service requests obey the global cover budget", async () => {
  const fetchStub = stubFetch();
  const calls: Array<Record<string, unknown>> = [];
  const previousSecret = Deno.env.get("CRON_SECRET");
  Deno.env.set("CRON_SECRET", "test-cover-budget-secret");
  try {
    const ctx = postCtx("inference/textToImage", {
      inputs: "a basket of apples",
    }, budgetClient(false, calls));
    const request = new Request(ctx.request, {
      headers: { "X-Cron-Secret": "test-cover-budget-secret" },
    });
    const error = await assertRejects(
      () => handlers.handlePost({ ...ctx, request, userId: null }),
      AppError,
    );
    assertEquals((error as AppError).code, "AI_BUDGET_EXCEEDED");
    assertEquals(fetchStub.calls.length, 0);
    assertEquals(calls.map(({ p_feature, p_user }) => [p_feature, p_user]), [
      ["cover_generate", null],
    ]);
  } finally {
    if (previousSecret === undefined) Deno.env.delete("CRON_SECRET");
    else Deno.env.set("CRON_SECRET", previousSecret);
    fetchStub.restore();
  }
});

// ---------------------------------------------------------------------------
// §5 item 4 (a-c) — cover-search budget gate: free search never gated
// ---------------------------------------------------------------------------

function coverDeps(
  calls: { search: number; generate: number; budget: number },
  opts: { budgetVerdict: boolean; searchHits: boolean },
  // deno-lint-ignore no-explicit-any
): any {
  const stored = new Map<string, Uint8Array>();
  return {
    store: (path: string, bytes: Uint8Array) => {
      const url = `https://api.foodshare.club/storage/v1/object/public/posts/${path}`;
      stored.set(url, bytes);
      return Promise.resolve(url);
    },
    verify: (url: string) => {
      const bytes = stored.get(url);
      return bytes ? Promise.resolve(bytes) : Promise.reject(new Error("readback 404"));
    },
    download: () => Promise.resolve(pngBytes),
    search: () => {
      calls.search++;
      if (!opts.searchHits) return Promise.reject(new Error("no reference"));
      return Promise.resolve({
        candidate: {
          pageId: 42,
          title: "Apples",
          caption: "crate of apples",
          imageUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/Apples.jpg",
          sourcePageUrl: "https://commons.wikimedia.org/wiki/File:Apples.jpg",
          license: "CC0" as const,
          licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
          artist: "tester",
        },
        query: "apples",
        confidence: 0.9,
        scope: "subject" as const,
        model: "commons-search-v1",
      });
    },
    generate: () => {
      calls.generate++;
      return Promise.reject(new Error("Z.AI must never be called here"));
    },
    budget: () => {
      calls.budget++;
      return Promise.resolve(opts.budgetVerdict);
    },
    render: (title: string, description: string) => renderTitleCard(title, description),
  };
}

const hitInput = {
  title: "Crate of fresh apples",
  description: "From the community orchard",
  postType: "food" as const,
  images: [],
};

Deno.test("cover-search: search HIT under exhausted budget → reference cover, zero consume calls", async () => {
  // §5.4 (a) search stub invoked, (b) zero Z.AI calls, (c) zero
  // consume_ai_budget calls — the gate wraps the resolved generate dep,
  // which never runs on a hit.
  const calls = { search: 0, generate: 0, budget: 0 };
  const deps = coverDeps(calls, { budgetVerdict: false, searchHits: true });
  const result = await createListingCover(
    hitInput,
    USER,
    {} as never,
    "test-budget",
    { quota: () => Promise.resolve(true), budget: deps.budget },
    { ...deps, budget: undefined },
  );
  assertEquals(calls.search, 1);
  assertEquals(calls.generate, 0);
  assertEquals(calls.budget, 0);
  assertEquals(result.images.length, 1);
  if (result.cover?.kind !== "reference") throw new Error("expected reference cover");
});

Deno.test("cover-search: override caller under exhausted budget + search miss stays loud", async () => {
  // The overrides-loud invariant: cover-search injects overrides, so
  // CoverBudgetExhausted surfaces instead of a silent floor cover.
  const calls = { search: 0, generate: 0, budget: 0 };
  const deps = coverDeps(calls, { budgetVerdict: false, searchHits: false });
  await assertRejects(
    () =>
      createListingCover(
        hitInput,
        USER,
        {} as never,
        "test-budget",
        { quota: () => Promise.resolve(true), budget: deps.budget },
        { ...deps, budget: undefined },
      ),
    Error,
  );
  assertEquals(calls.search, 1);
  assertEquals(calls.generate, 0);
  assertEquals(calls.budget, 1);
});

// ---------------------------------------------------------------------------
// §5 item 4 (d) — S6 default wiring degrades to the floor, not a 429
// ---------------------------------------------------------------------------

Deno.test("S6: search miss under exhausted budget → title-card floor, zero Z.AI calls, no 429", async () => {
  const calls = { search: 0, generate: 0, budget: 0 };
  const deps = coverDeps(calls, { budgetVerdict: false, searchHits: false });
  const result = await createListingCover(
    { ...hitInput, postType: "volunteer" },
    USER,
    {} as never,
    "test-budget",
    undefined, // no overrides — the S6 update-path wiring
    { ...deps, quota: () => Promise.resolve(true) },
  );
  assertEquals(calls.generate, 0);
  assertEquals(calls.budget, 1);
  assertEquals(result.images.length, 1);
  if (result.cover?.kind !== "title-card") throw new Error("expected the title-card floor");
  assertEquals(result.cover.renderer, "local-png-v1");
});

// ---------------------------------------------------------------------------
// §5 item 5 — alerts battery at a seeded 80% counter
// ---------------------------------------------------------------------------

const thresholds: AlertThresholds = {
  errorRatePercent: 1,
  errorRateMinSamples: 1000,
  p95LatencyMs: 2000,
  failedLoginMultiplier: 10,
  connectionPoolPercent: 80,
  vaultFailuresPerHour: 5,
  enrichQueuePendingMax: 100,
  aiBudgetWarnRatio: 0.8,
  aiBudgetCriticalRatio: 1.0,
  rowCountDeltaMax: 250,
  rowCountWindowMinutes: 15,
  appealSlaTargetHours: 168,
  appealSlaCriticalAgeMultiplier: 2,
  cohortRetentionMinCohort: 5,
  cohortRetentionDropThreshold: 0.5,
};

// deno-lint-ignore no-explicit-any
function alertsClient(configs: unknown[], counters: unknown[], upserts: any[]): any {
  return {
    from: (table: string) => {
      if (table === "feature_flags") {
        return {
          upsert: (row: unknown) => {
            upserts.push(row);
            return Promise.resolve({ error: null });
          },
        };
      }
      const rows = table === "ai_budget_config" ? configs : counters;
      const chain: Record<string, unknown> = {
        eq: () => chain,
        select: () => chain,
        then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
      };
      return chain;
    },
  };
}

Deno.test("alerts: seeded 80% counter emits ai-budget: chat at 80% (warning)", async () => {
  const upserts: unknown[] = [];
  const conditions = await checkAiBudgets(
    alertsClient(
      [{ feature: "chat", unit: "tokens", global_daily_limit: 1000, enabled: true }],
      [{ feature: "chat", used: 800 }],
      upserts,
    ),
    thresholds,
  );
  assertEquals(conditions.length, 1);
  assertEquals(conditions[0].type, "ai_budget_high");
  assertEquals(conditions[0].severity, "warning");
  assertEquals(conditions[0].message, "ai-budget: chat at 80%");
  assertEquals(conditions[0].value, 80);
  assertEquals(upserts.length, 0); // warn zone holds no degrade flag
});

Deno.test("alerts: 100% counter → critical + degrade flag flips on", async () => {
  const upserts: unknown[] = [];
  const conditions = await checkAiBudgets(
    alertsClient(
      [{ feature: "chat", unit: "tokens", global_daily_limit: 1000, enabled: true }],
      [{ feature: "chat", used: 1000 }],
      upserts,
    ),
    thresholds,
  );
  assertEquals(conditions.length, 1);
  assertEquals(conditions[0].severity, "critical");
  assertEquals(conditions[0].message, "ai-budget: chat at 100%");
  assertEquals(upserts.length, 1);
  // deno-lint-ignore no-explicit-any
  assertEquals((upserts[0] as any).flag_key, "ai_budget_degraded_chat");
  // deno-lint-ignore no-explicit-any
  assertEquals((upserts[0] as any).enabled, true);
});

Deno.test("alerts: below the warn ratio emits nothing (and clears the degrade flag)", async () => {
  const upserts: unknown[] = [];
  const conditions = await checkAiBudgets(
    alertsClient(
      [{ feature: "chat", unit: "tokens", global_daily_limit: 1000, enabled: true }],
      [{ feature: "chat", used: 500 }],
      upserts,
    ),
    thresholds,
  );
  assertEquals(conditions.length, 0);
  // Recovery: below the warn ratio the degrade flag flips back off.
  assertEquals(upserts.length, 1);
  // deno-lint-ignore no-explicit-any
  assertEquals((upserts[0] as any).enabled, false);
});

// ---------------------------------------------------------------------------
// §5 item 4 support — enrich queue gate
// ---------------------------------------------------------------------------

for (const candidates of [[], [{ id: 1, post_id: 2 }]]) {
  Deno.test(`enrich queue: ${candidates.length ? "lost claim" : "empty queue"} uses no budget`, async () => {
    let budgetCalls = 0;
    let updateCalls = 0;
    const claim = {
      in: () => claim,
      or: () => claim,
      select: () => Promise.resolve({ data: [], error: null }),
    };
    const query = {
      select: () => query,
      or: () => query,
      order: () => query,
      limit: () => Promise.resolve({ data: candidates, error: null }),
      update: () => {
        updateCalls++;
        return claim;
      },
    };
    const result = await processEnrichQueue({ from: () => query }, 10, false, {
      rpc: () => {
        budgetCalls++;
        return Promise.resolve({ data: false, error: null });
      },
    });
    assertEquals(result.processed, 0);
    assertEquals(result.placed, 0);
    assertEquals(budgetCalls, 0);
    assertEquals(updateCalls, candidates.length);
  });
}
