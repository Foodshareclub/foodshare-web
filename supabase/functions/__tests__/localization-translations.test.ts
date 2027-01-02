/**
 * Handler-level tests for `api-v1-localization/handlers/translations.ts`.
 *
 * Plan: architect comment 9079 on parent t_ba9016a7. One new file, no
 * production changes. The handler builds its own Supabase client, so the
 * only seam is the network layer supabase-js actually uses: a
 * `globalThis.fetch` PostgREST/GoTrue stub + `setupTestEnv`. Precedent:
 * `cache-hit-stamp.test.ts` (stubFetch + real client).
 *
 * Mock-fidelity rules (probe-learned, load-bearing):
 * - `.single()` / `.maybeSingle()` queries arrive with
 *   `Accept: application/vnd.pgrst.object+json` and need a bare-object
 *   response; array queries need an array. No rows = 406 `PGRST116`.
 * - `get_vault_secret` RPC returns 404, forcing the vault -> env fallback.
 * - `translationCache` is module-level with no reset export, so every test
 *   uses a unique `(locale, platform, features)` triple — except the two
 *   deliberate cache-hit tests, which reuse one triple within one test.
 *
 * Residual gaps (plan §8): cache TTL expiry has no clock seam, and
 * `experimentVariant` / `isPremium` are set but never read by the handler —
 * only the fetch behaviour is pinned here. `matchesTranslationETag` is
 * already covered by `localization-revalidation.test.ts` and is not
 * duplicated.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import translationsHandler from "../api-v1-localization/handlers/translations.ts";
import { cleanupTestEnv, setupTestEnv } from "./test-utils.ts";
import { resetSupabaseClient } from "../_shared/supabase.ts";

const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };
const BASE_URL = "http://localhost:54321";

const BASE_MESSAGES: Record<string, unknown> = {
  title: "Base title",
  greeting: "Hello",
  "feature.premium.title": "Premium title",
  "feature.beta.banner": "Beta banner",
};

interface TranslationRow {
  messages: Record<string, unknown>;
  version: string;
  updated_at: string;
}

function row(messages: Record<string, unknown> = BASE_MESSAGES, version = "v7"): TranslationRow {
  return { messages, version, updated_at: "2026-01-01T00:00:00.000Z" };
}

interface ChangeRow {
  key_path: string;
  old_value: string | null;
  new_value: string | null;
  change_type: "add" | "update" | "delete";
}

interface ProfileRow {
  preferred_locale: string | null;
  feature_flags: string[];
  is_premium: boolean;
}

interface FixtureState {
  rows: Record<string, TranslationRow>;
  changeLog: Record<string, ChangeRow[]>;
  auth: "ok" | "unauthorized" | "throw";
  profile: ProfileRow | null;
  experiment: { variant: string } | null;
  experimentError: boolean;
  throwOn: ReadonlySet<string>;
  analyticsStatus: number;
}

function defaultState(overrides: Partial<FixtureState> = {}): FixtureState {
  return {
    rows: { en: row(), de: row(), fr: row(), es: row() },
    changeLog: {},
    auth: "ok",
    profile: null,
    experiment: null,
    experimentError: false,
    throwOn: new Set<string>(),
    analyticsStatus: 201,
    ...overrides,
  };
}

interface CapturedCall {
  method: string;
  url: string;
  headers: Headers;
  body: string | null;
}

const PGRST116 = {
  code: "PGRST116",
  details: null,
  hint: null,
  message: "JSON object requested, multiple (or no) rows returned",
};

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function localeFromQuery(url: URL): string {
  const raw = url.searchParams.get("locale") ?? "";
  return raw.startsWith("eq.") ? raw.slice(3) : raw;
}

function stubFetch(state: FixtureState, captured: CapturedCall[]): typeof fetch {
  return (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    captured.push({
      method,
      url,
      headers,
      body: typeof init?.body === "string" ? init.body : null,
    });

    const parsed = new URL(url);
    const path = parsed.pathname;

    if (path.endsWith("/rpc/get_vault_secret")) {
      return jsonResponse(PGRST116, 404);
    }

    if (path.endsWith("/auth/v1/user")) {
      if (state.auth === "throw") throw new Error("stub: auth network failure");
      if (state.auth === "unauthorized") {
        return jsonResponse({ message: "Invalid JWT", code: "invalid_jwt" }, 401);
      }
      return jsonResponse({
        id: "user-1",
        aud: "authenticated",
        role: "authenticated",
        email: "user@example.com",
        created_at: "2026-01-01T00:00:00Z",
      }, 200);
    }

    if (path.endsWith("/rest/v1/translations")) {
      if (state.throwOn.has("translations")) {
        throw new Error("stub: translations network failure");
      }
      const found = state.rows[localeFromQuery(parsed)];
      if (!found) return jsonResponse(PGRST116, 406);
      const select = parsed.searchParams.get("select") ?? "";
      if (select.includes("messages")) {
        return jsonResponse(found, 200);
      }
      return jsonResponse({ version: found.version, updated_at: found.updated_at }, 200);
    }

    if (path.endsWith("/rest/v1/translation_change_log")) {
      if (state.throwOn.has("translation_change_log")) {
        throw new Error("stub: change log network failure");
      }
      return jsonResponse(state.changeLog[localeFromQuery(parsed)] ?? [], 200);
    }

    if (path.endsWith("/rest/v1/profiles")) {
      if (!state.profile) return jsonResponse(PGRST116, 406);
      return jsonResponse(state.profile, 200);
    }

    if (path.endsWith("/rest/v1/user_experiments")) {
      if (state.experimentError) {
        return jsonResponse({ message: "relation does not exist" }, 500);
      }
      if (!state.experiment) return jsonResponse(PGRST116, 406);
      return jsonResponse(state.experiment, 200);
    }

    if (path.endsWith("/rest/v1/translation_analytics")) {
      return jsonResponse([], state.analyticsStatus);
    }

    throw new Error(`unstubbed fetch: ${method} ${url}`);
  }) as typeof fetch;
}

interface SuccessBody {
  success: boolean;
  data: {
    messages: Record<string, unknown>;
    locale: string;
    version: string | null;
    updated_at: string | null;
    fallback?: boolean;
  };
  userContext?: { preferredLocale: string | null; featureFlags: string[] };
  delta?: {
    added: Record<string, string>;
    updated: Record<string, { old: string | null; new: string }>;
    deleted: string[];
  };
  stats?: { added: number; updated: number; deleted: number };
  meta: { cached: boolean; compressed: boolean; deltaSync: boolean; responseTimeMs: number };
  error?: string;
}

async function runWithStub(
  state: FixtureState,
  fn: (calls: CapturedCall[]) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  const captured: CapturedCall[] = [];
  globalThis.fetch = stubFetch(state, captured);
  setupTestEnv();
  try {
    await fn(captured);
  } finally {
    globalThis.fetch = originalFetch;
    cleanupTestEnv();
    resetSupabaseClient();
  }
}

function handlerCall(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return translationsHandler(new Request(`${BASE_URL}${path}`, init), CORS_HEADERS);
}

function translationsCalls(calls: CapturedCall[]): CapturedCall[] {
  return calls.filter((c) => new URL(c.url).pathname.endsWith("/rest/v1/translations"));
}

function changeLogCalls(calls: CapturedCall[]): CapturedCall[] {
  return calls.filter((c) => new URL(c.url).pathname.endsWith("/rest/v1/translation_change_log"));
}

function analyticsPosts(calls: CapturedCall[]): Record<string, unknown>[] {
  return calls
    .filter((c) =>
      c.method === "POST" && new URL(c.url).pathname.endsWith("/rest/v1/translation_analytics")
    )
    .map((c) => JSON.parse(c.body ?? "{}") as Record<string, unknown>);
}

// =============================================================================
// A. Method / defaults / validation
// =============================================================================

Deno.test("POST returns 405 with zero fetch calls", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const res = await handlerCall("/translations", { method: "POST" });
    assertEquals(res.status, 405);
    assertEquals(await res.json(), { success: false, error: "Method not allowed" });
    assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
    assertEquals(calls.length, 0);
  });
});

Deno.test("no query params defaults to en/ios full sync", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const res = await handlerCall("/translations");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.success, true);
    assertEquals(body.data.locale, "en");
    assertEquals(body.data.version, "v7");
    assertEquals(body.meta.cached, false);
    assertEquals(body.meta.deltaSync, false);
    assertEquals(res.headers.get("X-Cache"), "MISS");
    assertEquals(res.headers.get("ETag"), '"v7"');
    assertEquals(
      res.headers.get("Cache-Control"),
      "public, max-age=300, stale-while-revalidate=600",
    );
    assertEquals(translationsCalls(calls).length, 1);
    assertStringIncludes(translationsCalls(calls)[0].url, "locale=eq.en");
    assertEquals("userContext" in body, false);
  });
});

Deno.test("unsupported locale falls back to en", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const res = await handlerCall("/translations?locale=xx&platform=web&features=c03");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.locale, "en");
    assertStringIncludes(translationsCalls(calls)[0].url, "locale=eq.en");
  });
});

Deno.test("unknown platform is warn-only and still 200", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?platform=carrier-pigeon&features=c04");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.locale, "en");
  });
});

Deno.test("Accept-Encoding gzip does not enable compression", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?locale=es&features=c05", {
      headers: { "Accept-Encoding": "gzip" },
    });
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.meta.compressed, false);
    assertEquals(res.headers.get("Content-Encoding"), null);
  });
});

Deno.test("features with empty segments apply both flags once", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?platform=android&features=premium,,beta");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.messages.title, "Premium title");
    assertEquals(body.data.messages.banner, "Beta banner");
  });
});

Deno.test("duplicate features flag is deduped", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?platform=web&features=premium,premium");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.messages.title, "Premium title");
  });
});

Deno.test("empty features param leaves messages unchanged", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?platform=desktop&features=");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.messages, BASE_MESSAGES);
  });
});

// =============================================================================
// B. Full sync + feature flags
// =============================================================================

Deno.test("premium flag overrides title and retains the feature key", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?locale=de&features=premium");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.locale, "de");
    assertEquals(body.data.messages.title, "Premium title");
    assertEquals(body.data.messages["feature.premium.title"], "Premium title");
    assertEquals(body.data.messages.greeting, "Hello");
  });
});

Deno.test("two flags both apply and non-flag keys are untouched", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?locale=fr&platform=android&features=premium,beta");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.messages.title, "Premium title");
    assertEquals(body.data.messages.banner, "Beta banner");
    assertEquals(body.data.messages.greeting, "Hello");
  });
});

Deno.test("no flags returns messages byte-equal to the DB row", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?locale=de&platform=web");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.messages, BASE_MESSAGES);
  });
});

Deno.test("matching If-None-Match returns 304 and tracks analytics 304", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const res = await handlerCall("/translations?locale=es", {
      headers: { "If-None-Match": '"v7"' },
    });
    assertEquals(res.status, 304);
    assertEquals(await res.text(), "");
    assertEquals(res.headers.get("ETag"), '"v7"');
    assertEquals(analyticsPosts(calls).at(-1)?.status_code, 304);
  });
});

Deno.test("weak If-None-Match returns 304", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?locale=es&platform=android", {
      headers: { "If-None-Match": 'W/"v7"' },
    });
    assertEquals(res.status, 304);
    assertEquals(res.headers.get("ETag"), '"v7"');
  });
});

Deno.test("non-matching If-None-Match returns 200", async () => {
  await runWithStub(defaultState(), async () => {
    const res = await handlerCall("/translations?locale=es&platform=web", {
      headers: { "If-None-Match": '"other"' },
    });
    assertEquals(res.status, 200);
  });
});

Deno.test("analytics insert uses timestamp and omits created_at", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const res = await handlerCall("/translations?locale=de&platform=desktop");
    assertEquals(res.status, 200);
    const posts = analyticsPosts(calls);
    assertEquals(posts.length, 1);
    const post = posts[0];
    assertEquals(post.locale, "de");
    assertEquals(post.platform, "desktop");
    assertEquals(post.user_id, null);
    assertEquals(typeof post.response_time_ms, "number");
    assertEquals(post.cached, false);
    assertEquals(post.delta_sync, false);
    assertEquals(post.status_code, 200);
    assertEquals(typeof post.timestamp, "string");
    assertEquals("created_at" in post, false);
  });
});

Deno.test("analytics POST 500 still returns 200", async () => {
  await runWithStub(defaultState({ analyticsStatus: 500 }), async () => {
    const res = await handlerCall("/translations?locale=fr&platform=ios");
    assertEquals(res.status, 200);
  });
});

// =============================================================================
// C. Cache
// =============================================================================

Deno.test("second identical request is a cache HIT with no second translations fetch", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const first = await handlerCall("/translations?features=cache-a");
    assertEquals(first.status, 200);
    assertEquals((await first.json() as SuccessBody).meta.cached, false);

    const second = await handlerCall("/translations?features=cache-a");
    assertEquals(second.status, 200);
    const body = await second.json() as SuccessBody;
    assertEquals(body.meta.cached, true);
    assertEquals(second.headers.get("X-Cache"), "HIT");
    assertEquals(translationsCalls(calls).length, 1);
    const posts = analyticsPosts(calls);
    assertEquals(posts.length, 2);
    assertEquals(posts[1].cached, true);
  });
});

Deno.test("cached entry with matching If-None-Match returns 304 HIT without DB fetch", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const prime = await handlerCall("/translations?locale=de&platform=android&features=cache-b");
    assertEquals(prime.status, 200);

    const res = await handlerCall("/translations?locale=de&platform=android&features=cache-b", {
      headers: { "If-None-Match": '"v7"' },
    });
    assertEquals(res.status, 304);
    assertEquals(res.headers.get("X-Cache"), "HIT");
    assertEquals(res.headers.get("ETag"), '"v7"');
    assertEquals(translationsCalls(calls).length, 1);
    assertEquals(analyticsPosts(calls).at(-1)?.status_code, 304);
  });
});

// =============================================================================
// D. Auth context (best-effort, never fails anonymous)
// =============================================================================

Deno.test("no Authorization header returns anonymous shape and skips auth fetch", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const res = await handlerCall("/translations?locale=fr&platform=web&features=d14");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals("userContext" in body, false);
    assertEquals(calls.some((c) => c.url.includes("/auth/v1/user")), false);
  });
});

Deno.test("valid token serves profile preferred locale with profile flags", async () => {
  await runWithStub(
    defaultState({
      profile: { preferred_locale: "fr", feature_flags: ["premium"], is_premium: true },
      experiment: { variant: "b" },
    }),
    async (calls) => {
      const res = await handlerCall("/translations?locale=de", {
        headers: { Authorization: "Bearer test-token" },
      });
      assertEquals(res.status, 200);
      const body = await res.json() as SuccessBody;
      assertEquals(body.data.locale, "fr");
      assertEquals(body.userContext, { preferredLocale: "fr", featureFlags: ["premium"] });
      assertEquals(body.data.messages.title, "Premium title");
      assertStringIncludes(translationsCalls(calls)[0].url, "locale=eq.fr");
      const experimentCalls = calls.filter((c) =>
        new URL(c.url).pathname.endsWith("/rest/v1/user_experiments")
      );
      assertEquals(experimentCalls.length, 1);
    },
  );
});

Deno.test("unsupported profile preferred locale keeps the requested locale", async () => {
  await runWithStub(
    defaultState({
      profile: { preferred_locale: "xx", feature_flags: [], is_premium: false },
    }),
    async (calls) => {
      const res = await handlerCall("/translations?locale=de&platform=android&features=d16", {
        headers: { Authorization: "Bearer test-token" },
      });
      assertEquals(res.status, 200);
      const body = await res.json() as SuccessBody;
      assertEquals(body.data.locale, "de");
      assertEquals(body.userContext?.preferredLocale, "xx");
      assertStringIncludes(translationsCalls(calls)[0].url, "locale=eq.de");
    },
  );
});

Deno.test("rejected token returns anonymous 200", async () => {
  await runWithStub(defaultState({ auth: "unauthorized" }), async () => {
    const res = await handlerCall("/translations?locale=de&platform=web&features=d17", {
      headers: { Authorization: "Bearer bad-token" },
    });
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals("userContext" in body, false);
  });
});

Deno.test("missing profile and failing experiment still return user context", async () => {
  await runWithStub(defaultState({ profile: null, experimentError: true }), async () => {
    const res = await handlerCall("/translations?locale=de&features=d18", {
      headers: { Authorization: "Bearer test-token" },
    });
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.userContext, { preferredLocale: null, featureFlags: [] });
  });
});

Deno.test("auth fetch throwing returns anonymous 200", async () => {
  await runWithStub(defaultState({ auth: "throw" }), async () => {
    const res = await handlerCall("/translations?locale=de&platform=desktop&features=d19", {
      headers: { Authorization: "Bearer test-token" },
    });
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals("userContext" in body, false);
  });
});

// =============================================================================
// E. Delta sync
// =============================================================================

Deno.test("delta sync returns added, updated and deleted with stats", async () => {
  await runWithStub(
    defaultState({
      changeLog: {
        es: [
          { key_path: "k1", old_value: null, new_value: "one", change_type: "add" },
          { key_path: "k2", old_value: "old-two", new_value: "new-two", change_type: "update" },
          { key_path: "k3", old_value: "three", new_value: null, change_type: "delete" },
        ],
      },
    }),
    async () => {
      const res = await handlerCall("/translations?locale=es&version=v6&features=e20");
      assertEquals(res.status, 200);
      const body = await res.json() as SuccessBody;
      assertEquals(body.meta.deltaSync, true);
      assertEquals(body.data.messages, {});
      assertEquals(body.data.version, "v7");
      assertEquals(body.delta, {
        added: { k1: "one" },
        updated: { k2: { old: "old-two", new: "new-two" } },
        deleted: ["k3"],
      });
      assertEquals(body.stats, { added: 1, updated: 1, deleted: 1 });
      assertEquals(res.headers.get("X-Delta-Sync"), "true");
      assertEquals(res.headers.get("ETag"), '"v7"');
    },
  );
});

Deno.test("add then delete of the same key collapses to a 304 no-changes", async () => {
  await runWithStub(
    defaultState({
      changeLog: {
        es: [
          { key_path: "k", old_value: null, new_value: "one", change_type: "add" },
          { key_path: "k", old_value: "one", new_value: null, change_type: "delete" },
        ],
      },
    }),
    async () => {
      const res = await handlerCall(
        "/translations?locale=es&platform=android&version=v6&features=e21a",
      );
      assertEquals(res.status, 304);
      assertEquals(res.headers.get("X-Delta-Sync"), "true");
      assertEquals(res.headers.get("X-No-Changes"), "true");
      assertEquals(res.headers.get("ETag"), '"v7"');
    },
  );
});

Deno.test("add then update of the same key keeps a single added with latest value", async () => {
  await runWithStub(
    defaultState({
      changeLog: {
        es: [
          { key_path: "k", old_value: null, new_value: "first", change_type: "add" },
          { key_path: "k", old_value: "first", new_value: "latest", change_type: "update" },
        ],
      },
    }),
    async () => {
      const res = await handlerCall(
        "/translations?locale=es&platform=web&version=v6&features=e21b",
      );
      assertEquals(res.status, 200);
      const body = await res.json() as SuccessBody;
      assertEquals(body.delta, { added: { k: "latest" }, updated: {}, deleted: [] });
      assertEquals(body.stats, { added: 1, updated: 0, deleted: 0 });
    },
  );
});

Deno.test("update then delete of the same key reports deleted only", async () => {
  await runWithStub(
    defaultState({
      changeLog: {
        es: [
          { key_path: "k", old_value: "old", new_value: "new", change_type: "update" },
          { key_path: "k", old_value: "new", new_value: null, change_type: "delete" },
        ],
      },
    }),
    async () => {
      const res = await handlerCall(
        "/translations?locale=es&platform=desktop&version=v6&features=e21c",
      );
      assertEquals(res.status, 200);
      const body = await res.json() as SuccessBody;
      assertEquals(body.delta, { added: {}, updated: {}, deleted: ["k"] });
      assertEquals(body.stats, { added: 0, updated: 0, deleted: 1 });
    },
  );
});

Deno.test("version equal to current falls through to full sync without change-log fetch", async () => {
  await runWithStub(defaultState(), async (calls) => {
    const res = await handlerCall("/translations?locale=fr&version=v7&features=e22");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.meta.deltaSync, false);
    assertEquals(body.meta.cached, false);
    assertEquals(res.headers.get("X-Cache"), "MISS");
    assertEquals(changeLogCalls(calls).length, 0);
  });
});

Deno.test("empty change log falls through to full sync", async () => {
  await runWithStub(defaultState({ changeLog: { fr: [] } }), async (calls) => {
    const res = await handlerCall(
      "/translations?locale=fr&platform=android&version=v6&features=e23",
    );
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.meta.deltaSync, false);
    assertEquals("delta" in body, false);
    assertEquals(changeLogCalls(calls).length, 1);
  });
});

Deno.test("change-log fetch throwing falls back to full sync, not 500", async () => {
  await runWithStub(
    defaultState({
      throwOn: new Set(["translation_change_log"]),
    }),
    async () => {
      const res = await handlerCall("/translations?locale=fr&platform=web&version=v6&features=e24");
      assertEquals(res.status, 200);
      const body = await res.json() as SuccessBody;
      assertEquals(body.meta.deltaSync, false);
      assertEquals(body.data.locale, "fr");
    },
  );
});

// =============================================================================
// F. Fallback / errors
// =============================================================================

Deno.test("missing locale falls back to en with generated ETag and flag overrides", async () => {
  await runWithStub(defaultState({ rows: { en: row() } }), async (calls) => {
    const res = await handlerCall("/translations?locale=de&platform=android&features=premium");
    assertEquals(res.status, 200);
    const body = await res.json() as SuccessBody;
    assertEquals(body.data.locale, "en");
    assertEquals(body.data.fallback, true);
    assertEquals(body.data.messages.title, "Premium title");
    assertEquals(res.headers.get("X-Fallback"), "true");
    assertEquals(res.headers.get("X-Cache"), "MISS");
    const etag = res.headers.get("ETag");
    assert(etag !== null && etag !== '"v7"', `fallback ETag must be generated, got ${etag}`);
    assertEquals(translationsCalls(calls).length, 2);
    assertStringIncludes(translationsCalls(calls)[0].url, "locale=eq.de");
    assertStringIncludes(translationsCalls(calls)[1].url, "locale=eq.en");
  });
});

Deno.test("missing locale and missing en returns 404", async () => {
  await runWithStub(defaultState({ rows: {} }), async (calls) => {
    const res = await handlerCall("/translations?locale=de&platform=web&features=f26");
    assertEquals(res.status, 404);
    assertEquals(await res.json(), { success: false, error: "No translations found" });
    assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
    assertEquals(translationsCalls(calls).length, 2);
  });
});

Deno.test("translations fetch throwing falls back and returns 404, not 500", async () => {
  // Plan §6 case 27 assumed a fetch rejection reaches the outer catch.
  // It does not: postgrest-js converts a rejected fetch into an error
  // object, so the handler takes the locale-fallback path and the
  // fallback query fails the same way. Pinned as observed.
  await runWithStub(
    defaultState({
      throwOn: new Set(["translations"]),
    }),
    async (calls) => {
      const res = await handlerCall("/translations?features=f27");
      assertEquals(res.status, 404);
      assertEquals(await res.json(), { success: false, error: "No translations found" });
      // Transport retries multiply the attempts, so pin only that the
      // fallback query was attempted, not an exact call count.
      assert(
        translationsCalls(calls).some((c) => c.url.includes("locale=eq.en")),
        "fallback query to en was attempted",
      );
    },
  );
});

Deno.test("malformed row with null messages and a feature flag returns 500", async () => {
  // Downstream returns a row whose `messages` is null; with a feature
  // flag active, applyFeatureFlagOverrides calls Object.entries(null)
  // and the outer catch answers 500.
  await runWithStub(
    defaultState({
      rows: {
        en: {
          messages: null as unknown as Record<string, unknown>,
          version: "v7",
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      },
    }),
    async () => {
      const res = await handlerCall("/translations?features=premium");
      assertEquals(res.status, 500);
      assertEquals(await res.json(), { success: false, error: "Internal server error" });
      assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
    },
  );
});

Deno.test("missing SUPABASE_ANON_KEY returns 500", async () => {
  await runWithStub(defaultState(), async () => {
    Deno.env.delete("SUPABASE_ANON_KEY");
    const res = await handlerCall("/translations?features=f28");
    assertEquals(res.status, 500);
    assertEquals(await res.json(), { success: false, error: "Internal server error" });
  });
});
