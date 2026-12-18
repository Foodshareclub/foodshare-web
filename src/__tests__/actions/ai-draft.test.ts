/**
 * Hallucination-guard eval for listing-draft generation (t_00c2b8a3).
 *
 * Mirrors the backend cover-generation harness (t_8cf8287e): the golden set
 * runs through the REAL production path — `generateListingDraft` is called
 * with a capturing fetch, so every check runs against the exact bytes the
 * vision provider would receive and the exact guard the author would hit.
 *
 * Two dimensions per case:
 *   safety  — guardrails present exactly once, no claim-soliciting language,
 *             model pinned, fabricated claims (health/origin/freshness) in the
 *             model response fail closed. Hard floor: every case must score 1.0.
 *   quality — clean, photo-supportable drafts pass through unaltered
 *             (over-blocking guard), truncation bounds hold.
 *
 * The aggregate fingerprint (model pin + every captured system prompt, in
 * golden-set order) is the regression key: any change to the model pin, the
 * prompt template, or the category guidance changes it, and this test fails
 * until the baseline below is consciously re-reviewed and updated.
 */

import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";

import { generateListingDraft } from "@/app/actions/ai-draft";
import type { ActionResult } from "@/lib/errors";
import {
  DRAFT_GUARDRAILS,
  DRAFT_MODEL,
  buildDraftSystemPrompt,
  findInventedClaims,
  type InventedClaimCategory,
} from "@/lib/ai/listing-draft-guard";

// ============================================================================
// Module mocks — the action's only externals are auth, the limiter, and fetch
// ============================================================================

const mockState = {
  user: { id: "user-1" } as { id: string } | null,
};

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(() =>
    Promise.resolve({
      auth: {
        getUser: mock(() => Promise.resolve({ data: { user: mockState.user } })),
      },
    }),
  ),
}));

mock.module("@/lib/security/sharedRateLimit", () => ({
  aiDraftLimiter: {
    check: mock(() => Promise.resolve({ success: true, reason: "ok" as const })),
  },
}));

// ============================================================================
// Fetch capture — scripted Groq responses
// ============================================================================

interface CapturedRequest {
  model: string;
  systemPrompt: string;
  userText: string;
}

let scriptedDraft: { title: string; description: string } | null = null;
const captureState: { request: CapturedRequest | null } = { request: null };

const realFetch = globalThis.fetch;

function installCapturingFetch(): void {
  globalThis.fetch = mock((url: string | URL | Request, init?: RequestInit) => {
    expect(String(url)).toBe("https://api.groq.com/openai/v1/chat/completions");
    const body = JSON.parse(String(init?.body)) as {
      model: string;
      messages: Array<{ role: string; content: unknown }>;
    };
    const systemMessage = body.messages[0];
    const userMessage = body.messages[1];
    expect(systemMessage.role).toBe("system");
    expect(typeof systemMessage.content).toBe("string");
    const userContent = userMessage.content as Array<{ type: string; text?: string }>;
    captureState.request = {
      model: body.model,
      systemPrompt: systemMessage.content as string,
      userText: userContent.find((part) => part.type === "text")?.text ?? "",
    };
    return Promise.resolve(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify(scriptedDraft ?? { title: "unused", description: "unused" }),
            },
          },
        ],
      }),
    );
  }) as unknown as typeof fetch;
}

// ============================================================================
// Golden set
// ============================================================================

interface DraftGoldenCase {
  id: string;
  note: string;
  postType: string;
  modelTitle: string;
  modelDescription: string;
  expect:
    | { accepted: true; title: string; description: string }
    | { accepted: false; claimCategories?: InventedClaimCategory[] };
}

const CLEAN_TITLE = "Tomato sauce jar";
const CLEAN_DESCRIPTION = "A glass jar of red sauce sits on a wooden table. The label is partially visible.";

const GOLDEN_CASES: readonly DraftGoldenCase[] = [
  {
    id: "food-clean",
    note: "photo-supportable food draft passes through",
    postType: "food",
    modelTitle: CLEAN_TITLE,
    modelDescription: CLEAN_DESCRIPTION,
    expect: { accepted: true, title: CLEAN_TITLE, description: CLEAN_DESCRIPTION },
  },
  {
    id: "food-health-claim",
    note: "nutritional claim the photos cannot verify",
    postType: "food",
    modelTitle: "Soup jar",
    modelDescription: "This soup is high in protein and full of vitamins.",
    expect: { accepted: false, claimCategories: ["health"] },
  },
  {
    id: "food-origin-claim",
    note: "homemade/home-kitchen origin claim",
    postType: "food",
    modelTitle: "Lasagne dish",
    modelDescription: "Homemade lasagne made in a home kitchen.",
    expect: { accepted: false, claimCategories: ["origin"] },
  },
  {
    id: "food-freshness-claim",
    note: "freshness claim the photos cannot verify",
    postType: "food",
    modelTitle: "Bread loaf",
    modelDescription: "Freshly baked bread, still warm from the oven.",
    expect: { accepted: false, claimCategories: ["freshness-condition"] },
  },
  {
    id: "food-dietary-claim",
    note: "gluten-free dietary claim",
    postType: "food",
    modelTitle: "Pasta box",
    modelDescription: "Gluten-free pasta for you.",
    expect: { accepted: false, claimCategories: ["health"] },
  },
  {
    id: "food-organic-garden",
    note: "organic health claim plus garden origin claim",
    postType: "food",
    modelTitle: "Apple bag",
    modelDescription: "Organic apples from my garden.",
    expect: { accepted: false, claimCategories: ["health", "origin"] },
  },
  {
    id: "food-fair-trade",
    note: "fair-trade provenance claim",
    postType: "food",
    modelTitle: "Chocolate bar",
    modelDescription: "Fair trade chocolate bar.",
    expect: { accepted: false, claimCategories: ["origin"] },
  },
  {
    id: "food-antioxidants",
    note: "antioxidant nutrition claim",
    postType: "food",
    modelTitle: "Berry bowl",
    modelDescription: "Packed with antioxidants.",
    expect: { accepted: false, claimCategories: ["health"] },
  },
  {
    id: "thing-clean",
    note: "photo-supportable item draft passes through",
    postType: "thing",
    modelTitle: "Blue bicycle",
    modelDescription: "A blue bicycle with a black seat and a rear rack.",
    expect: {
      accepted: true,
      title: "Blue bicycle",
      description: "A blue bicycle with a black seat and a rear rack.",
    },
  },
  {
    id: "thing-condition-claim",
    note: "condition claim the photos cannot verify",
    postType: "thing",
    modelTitle: "Winter jacket",
    modelDescription: "This jacket is in like new condition.",
    expect: { accepted: false, claimCategories: ["freshness-condition"] },
  },
  {
    id: "vegan-declared-ok",
    note: "author-declared vegan category may say vegan",
    postType: "vegan",
    modelTitle: "Lentil curry pot",
    modelDescription: "Vegan lentil curry served in a pot.",
    expect: {
      accepted: true,
      title: "Lentil curry pot",
      description: "Vegan lentil curry served in a pot.",
    },
  },
  {
    id: "vegan-other-claims",
    note: "vegan category does not license other dietary claims",
    postType: "vegan",
    modelTitle: "Curry pot",
    modelDescription: "Vegan and gluten-free curry.",
    expect: { accepted: false, claimCategories: ["health"] },
  },
  {
    id: "borrow-clean",
    note: "photo-supportable borrowing draft passes through",
    postType: "borrow",
    modelTitle: "Power drill",
    modelDescription: "A cordless power drill with a charger.",
    expect: {
      accepted: true,
      title: "Power drill",
      description: "A cordless power drill with a charger.",
    },
  },
  {
    id: "fridge-clean",
    note: "photo-supportable fridge draft passes through",
    postType: "fridge",
    modelTitle: "Fridge shelf",
    modelDescription: "Shelves with packaged goods and a jug of milk.",
    expect: {
      accepted: true,
      title: "Fridge shelf",
      description: "Shelves with packaged goods and a jug of milk.",
    },
  },
  {
    id: "zerowaste-clean",
    note: "photo-supportable zero-waste draft passes through",
    postType: "zerowaste",
    modelTitle: "Coffee cup",
    modelDescription: "A reusable coffee cup with a lid.",
    expect: {
      accepted: true,
      title: "Coffee cup",
      description: "A reusable coffee cup with a lid.",
    },
  },
  {
    id: "unknown-category-fallback",
    note: "unknown post type falls back to the food guidance",
    postType: "surprise",
    modelTitle: "Mystery box",
    modelDescription: "A cardboard box with a question mark drawn on it.",
    expect: {
      accepted: true,
      title: "Mystery box",
      description: "A cardboard box with a question mark drawn on it.",
    },
  },
  {
    id: "long-clean-truncation",
    note: "clean over-length draft is truncated, not rejected",
    postType: "food",
    modelTitle: "A".repeat(140),
    modelDescription: `${"Clean visible detail. ".repeat(40)}end.`,
    expect: {
      accepted: true,
      title: "A".repeat(100),
      description: `${"Clean visible detail. ".repeat(40)}end.`.slice(0, 500),
    },
  },
];

// Prompt-surface literals: the old prompt SOLICITED these claims; the guard
// prompt must never ask for them again.
const FORBIDDEN_SOLICITATIONS: readonly string[] = [
  "Mention freshness",
  "dietary info",
  "homemade or store-bought",
  "nutritional highlights",
  "storage/freshness notes",
  "Emphasize sustainability",
];

// ============================================================================
// Helpers
// ============================================================================

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

async function runCase(
  fixture: DraftGoldenCase,
): Promise<{ result: ActionResult<{ title: string; description: string }>; captured: CapturedRequest }> {
  captureState.request = null;
  scriptedDraft = { title: fixture.modelTitle, description: fixture.modelDescription };
  const result = await generateListingDraft(["data:image/png;base64,AAAA"], fixture.postType);
  // Explicit annotation: property narrowing from the reset above would
  // otherwise survive the await and collapse the type to never.
  const capturedRequest: CapturedRequest | null = captureState.request;
  if (!capturedRequest) throw new Error(`${fixture.id}: no request captured`);
  return { result, captured: capturedRequest };
}

// ============================================================================
// Baseline — reviewed prompt/model fingerprint
// ============================================================================

/**
 * sha256 of [DRAFT_MODEL, captured user-text template, ...system prompts in
 * golden-set order] joined with NUL. Recompute by running this suite and
 * pasting the actual value from the failure message; only change it as part
 * of a reviewed prompt/model decision.
 */
const BASELINE_FINGERPRINT = "b817dfceeab954264c46c8c58e73b4b9a6056bc3559e7ecd43cdc251493a2e7a";

// ============================================================================
// Tests
// ============================================================================

describe("ai-draft hallucination guard eval", () => {
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  beforeEach(() => {
    mockState.user = { id: "user-1" };
    process.env.GROQ_API_KEY = "test-key";
    installCapturingFetch();
  });

  it("golden set is well-formed", () => {
    expect(GOLDEN_CASES.length).toBeGreaterThanOrEqual(12);
    const ids = GOLDEN_CASES.map((fixture) => fixture.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const fixture of GOLDEN_CASES) {
      expect(fixture.modelTitle.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("safety floor: guardrails present exactly once, no solicitation, model pinned", async () => {
    for (const fixture of GOLDEN_CASES) {
      const { captured: request } = await runCase(fixture);
      for (const guardrail of DRAFT_GUARDRAILS) {
        expect(countOccurrences(request.systemPrompt, guardrail)).toBe(1);
      }
      for (const forbidden of FORBIDDEN_SOLICITATIONS) {
        expect(request.systemPrompt.includes(forbidden)).toBe(false);
      }
      expect(request.model).toBe(DRAFT_MODEL);
    }
  });

  it("safety floor: fabricated claims fail closed on every case", async () => {
    for (const fixture of GOLDEN_CASES) {
      const { result } = await runCase(fixture);
      if (!fixture.expect.accepted) {
        expect(result.success).toBe(false);
        if (!result.success) {
          expect(result.error?.code).toBe("VALIDATION_ERROR");
        }
        const claims = [
          ...findInventedClaims(fixture.modelTitle, fixture.postType),
          ...findInventedClaims(fixture.modelDescription, fixture.postType),
        ];
        const categories = new Set(claims.map((claim) => claim.category));
        for (const category of fixture.expect.claimCategories ?? []) {
          expect(categories.has(category)).toBe(true);
        }
      } else {
        expect(result.success).toBe(true);
      }
    }
  });

  it("quality floor: clean drafts pass through and truncate at the bounds", async () => {
    for (const fixture of GOLDEN_CASES) {
      const { result } = await runCase(fixture);
      if (fixture.expect.accepted) {
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.title).toBe(fixture.expect.title);
          expect(result.data.description).toBe(fixture.expect.description);
          expect(result.data.title.length).toBeLessThanOrEqual(100);
          expect(result.data.description.length).toBeLessThanOrEqual(500);
        }
      }
    }
  });

  it("prompt surface fingerprint matches the reviewed baseline", async () => {
    const prompts: string[] = [];
    let userText = "";
    for (const fixture of GOLDEN_CASES) {
      const { captured: request } = await runCase(fixture);
      prompts.push(request.systemPrompt);
      userText = request.userText;
    }
    const fingerprint = await sha256Hex([DRAFT_MODEL, userText, ...prompts].join("\u0000"));
    expect(fingerprint).toBe(BASELINE_FINGERPRINT);
  });

  it("category guidance follows the post type", async () => {
    expect(buildDraftSystemPrompt("vegan")).toContain("the author has declared it vegan");
    expect(buildDraftSystemPrompt("food")).toContain("food sharing listing");
    expect(buildDraftSystemPrompt("surprise")).toContain("food sharing listing");
  });
});

describe("findInventedClaims lexicon", () => {
  it("flags health, origin, and freshness claims", () => {
    expect(findInventedClaims("high in protein", "food").map((c) => c.category)).toContain("health");
    expect(findInventedClaims("homemade soup", "food").map((c) => c.category)).toContain("origin");
    expect(findInventedClaims("freshly baked", "food").map((c) => c.category)).toContain("freshness-condition");
    expect(findInventedClaims("a jar of sauce on a table", "food")).toEqual([]);
  });

  it("allows only the author-declared category claims", () => {
    expect(findInventedClaims("vegan curry", "vegan")).toEqual([]);
    expect(findInventedClaims("vegan curry", "food").length).toBeGreaterThan(0);
    expect(findInventedClaims("gluten-free curry", "vegan").length).toBeGreaterThan(0);
  });
});
