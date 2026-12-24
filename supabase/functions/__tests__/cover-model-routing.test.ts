/**
 * Cost-aware cover-generation routing (t_a6bb6496).
 *
 * The ladder's contract: cheapest tier first, escalate on any observable
 * miss, one ledger row per attempt, and a budget guard that fails closed —
 * no paid call when the cap is reached or the check itself cannot run.
 * DI-mock convention throughout: no network, no live credentials.
 */

import { assertEquals, assertRejects } from "@std/assert";
import { ServiceUnavailableError } from "../_shared/errors.ts";
import {
  DEFAULT_MONTHLY_BUDGET_USD,
  FLUX_SCHNELL_COST_USD,
  GLM_IMAGE_COST_USD,
  monthlyBudgetUsd,
  routeCoverGeneration,
} from "../api-v1-products/lib/cover-model-routing.ts";
import type { CoverInput } from "../api-v1-products/lib/listing-cover.ts";

const INPUT: CoverInput = {
  title: "Organic apples",
  description: "Fresh apples from the garden",
  postType: "food",
  images: [],
};

// A 1x1 PNG: passes magic-byte validation (rasterType) without any network.
const PNG = new Uint8Array([
  137,
  80,
  78,
  71,
  13,
  10,
  26,
  10,
  0,
  0,
  0,
  13,
  73,
  72,
  68,
  82,
]);

interface LedgerCall {
  fn: string;
  args: Record<string, unknown>;
}

function mockClient(overrides: {
  budget?: boolean | "error" | "throw";
  recordError?: boolean;
} = {}) {
  const calls: LedgerCall[] = [];
  const client = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "check_ai_generation_budget") {
        if (overrides.budget === "throw") return Promise.reject(new Error("db down"));
        if (overrides.budget === "error") {
          return Promise.resolve({ data: null, error: { message: "permission denied" } });
        }
        return Promise.resolve({ data: overrides.budget ?? true, error: null });
      }
      if (overrides.recordError) {
        return Promise.resolve({ data: null, error: { message: "ledger down" } });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { client: client as never, calls };
}

Deno.test("routing: cheapest tier succeeds first and escalation is never called", async () => {
  const { client, calls } = mockClient();
  let escalated = 0;
  const result = await routeCoverGeneration(INPUT, {
    supabase: client,
    monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
    generateCheap: () =>
      Promise.resolve({
        bytes: PNG,
        provider: "huggingface" as const,
        model: "black-forest-labs/FLUX.1-schnell",
      }),
    generateEscalated: () => {
      escalated += 1;
      return Promise.resolve({ imageUrl: "https://example.org/x.png", model: "glm-image" });
    },
  });
  assertEquals(escalated, 0);
  assertEquals("bytes" in result ? result.provider : "zai", "huggingface");
  const records = calls.filter((c) => c.fn === "record_ai_generation_cost");
  assertEquals(records.length, 1);
  assertEquals(records[0].args.p_provider, "huggingface");
  assertEquals(records[0].args.p_outcome, "succeeded");
  assertEquals(records[0].args.p_estimated_cost_usd, FLUX_SCHNELL_COST_USD);
  assertEquals(records[0].args.p_tier, 0);
});

Deno.test("routing: a cheap-tier miss escalates to the pinned model and records both attempts", async () => {
  const { client, calls } = mockClient();
  const result = await routeCoverGeneration(INPUT, {
    supabase: client,
    monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
    generateCheap: () => Promise.reject(new Error("provider 500")),
    generateEscalated: () =>
      Promise.resolve({ imageUrl: "https://example.org/x.png", model: "glm-image" }),
  });
  assertEquals("imageUrl" in result ? result.model : "", "glm-image");
  const records = calls.filter((c) => c.fn === "record_ai_generation_cost");
  assertEquals(records.length, 2);
  assertEquals(records[0].args.p_outcome, "failed");
  assertEquals(records[0].args.p_provider, "huggingface");
  assertEquals(records[1].args.p_outcome, "succeeded");
  assertEquals(records[1].args.p_provider, "zai");
  assertEquals(records[1].args.p_estimated_cost_usd, GLM_IMAGE_COST_USD);
});

Deno.test("routing: non-raster bytes from the cheap tier are a miss, not a cover", async () => {
  const { client } = mockClient();
  let escalated = 0;
  const result = await routeCoverGeneration(INPUT, {
    supabase: client,
    monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
    generateCheap: () =>
      Promise.resolve({ bytes: new Uint8Array(64), provider: "huggingface" as const, model: "x" }),
    generateEscalated: () => {
      escalated += 1;
      return Promise.resolve({ imageUrl: "https://example.org/x.png", model: "glm-image" });
    },
  });
  assertEquals(escalated, 1);
  assertEquals("imageUrl" in result ? result.model : "", "glm-image");
});

Deno.test("routing: budget reached refuses paid generation and records the refusal", async () => {
  const { client, calls } = mockClient({ budget: false });
  let cheap = 0;
  let escalated = 0;
  await assertRejects(
    () =>
      routeCoverGeneration(INPUT, {
        supabase: client,
        monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
        generateCheap: () => {
          cheap += 1;
          return Promise.resolve({ bytes: PNG, provider: "huggingface" as const, model: "x" });
        },
        generateEscalated: () => {
          escalated += 1;
          return Promise.resolve({ imageUrl: "https://example.org/x.png", model: "glm-image" });
        },
      }),
    ServiceUnavailableError,
  );
  assertEquals(cheap, 0);
  assertEquals(escalated, 0);
  const records = calls.filter((c) => c.fn === "record_ai_generation_cost");
  assertEquals(records.length, 1);
  assertEquals(records[0].args.p_outcome, "budget_exceeded");
  assertEquals(records[0].args.p_estimated_cost_usd, 0);
});

Deno.test("routing: an errored budget check fails closed — no paid call is made", async () => {
  const { client } = mockClient({ budget: "error" });
  let cheap = 0;
  await assertRejects(
    () =>
      routeCoverGeneration(INPUT, {
        supabase: client,
        monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
        generateCheap: () => {
          cheap += 1;
          return Promise.resolve({ bytes: PNG, provider: "huggingface" as const, model: "x" });
        },
      }),
    ServiceUnavailableError,
  );
  assertEquals(cheap, 0);
});

Deno.test("routing: a thrown budget check also fails closed", async () => {
  const { client } = mockClient({ budget: "throw" });
  await assertRejects(
    () =>
      routeCoverGeneration(INPUT, {
        supabase: client,
        monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
        generateCheap: () =>
          Promise.resolve({ bytes: PNG, provider: "huggingface" as const, model: "x" }),
      }),
    ServiceUnavailableError,
  );
});

Deno.test("routing: a ledger write failure never fails the cover", async () => {
  const { client } = mockClient({ recordError: true });
  const result = await routeCoverGeneration(INPUT, {
    supabase: client,
    monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
    generateCheap: () =>
      Promise.resolve({
        bytes: PNG,
        provider: "huggingface" as const,
        model: "black-forest-labs/FLUX.1-schnell",
      }),
  });
  assertEquals("bytes" in result ? result.provider : "zai", "huggingface");
});

Deno.test("routing: both tiers missing throws the escalation error", async () => {
  const { client, calls } = mockClient();
  await assertRejects(
    () =>
      routeCoverGeneration(INPUT, {
        supabase: client,
        monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
        generateCheap: () => Promise.reject(new Error("cheap down")),
        generateEscalated: () => Promise.reject(new Error("zai down")),
      }),
    Error,
    "zai down",
  );
  const records = calls.filter((c) => c.fn === "record_ai_generation_cost");
  assertEquals(records.length, 2);
  assertEquals(records.every((r) => r.args.p_outcome === "failed"), true);
});

Deno.test("budget: the env override parses, and garbage falls back to the default", () => {
  const original = Deno.env.get("AI_COVER_MONTHLY_BUDGET_USD");
  try {
    Deno.env.set("AI_COVER_MONTHLY_BUDGET_USD", "42.5");
    assertEquals(monthlyBudgetUsd(), 42.5);
    Deno.env.set("AI_COVER_MONTHLY_BUDGET_USD", "not-a-number");
    assertEquals(monthlyBudgetUsd(), DEFAULT_MONTHLY_BUDGET_USD);
    Deno.env.set("AI_COVER_MONTHLY_BUDGET_USD", "-1");
    assertEquals(monthlyBudgetUsd(), DEFAULT_MONTHLY_BUDGET_USD);
    Deno.env.delete("AI_COVER_MONTHLY_BUDGET_USD");
    assertEquals(monthlyBudgetUsd(), DEFAULT_MONTHLY_BUDGET_USD);
  } finally {
    if (original === undefined) Deno.env.delete("AI_COVER_MONTHLY_BUDGET_USD");
    else Deno.env.set("AI_COVER_MONTHLY_BUDGET_USD", original);
  }
});
