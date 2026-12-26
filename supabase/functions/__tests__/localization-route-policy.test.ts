/**
 * Every localization POST has one authorization policy.
 *
 * Public: translate-content, get-translations.
 * Service: queue drains, backfills, prewarm, batch translation, updates.
 * User-bound: sync-to-redis (the DB trigger uses the service key).
 */

import { assertEquals, assertThrows } from "@std/assert";
import { ForbiddenError } from "../_shared/errors.ts";
import {
  authorizeLocalizationPost,
  rebuildHandlerRequest,
  SERVICE_POST_ROUTES,
} from "../api-v1-localization/lib/route-policy.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { applyPublishedFilter } from "../api-v1-localization/handlers/get-translations.ts";
import translateContentHandler from "../api-v1-localization/handlers/translate-content.ts";

// The policy reads the secret at call time. Set it once for this test module
// so the positive service cases do not depend on test ordering.
Deno.env.set("INTERNAL_SERVICE_SECRET", "test-internal-secret");

function context(
  headers: Record<string, string> = {},
  userId: string | null = null,
  body: unknown = {},
): Pick<HandlerContext, "request" | "userId" | "body"> {
  return {
    request: { headers: new Headers(headers) } as unknown as Request,
    userId,
    body,
  };
}

Deno.test("localization policy: internal writes reject anonymous callers", () => {
  for (const route of SERVICE_POST_ROUTES) {
    assertThrows(
      () => authorizeLocalizationPost(context(), route),
      ForbiddenError,
    );
  }
});

Deno.test("localization policy: sync-to-redis requires an owner or service", () => {
  assertThrows(
    () => authorizeLocalizationPost(context({}, null, { userId: "user-a" }), "sync-to-redis"),
    ForbiddenError,
  );
  assertThrows(
    () => authorizeLocalizationPost(context({}, "user-b", { userId: "user-a" }), "sync-to-redis"),
    ForbiddenError,
  );

  // A signed-in user may sync their own locale.
  authorizeLocalizationPost(context({}, "user-a", { userId: "user-a" }), "sync-to-redis");

  // The database trigger presents the service key and may address any user.
  authorizeLocalizationPost(
    context({ authorization: "Bearer test-internal-secret" }, null, { userId: "user-a" }),
    "sync-to-redis",
  );
});

Deno.test("localization policy: public POST routes stay public", () => {
  authorizeLocalizationPost(context(), "translate");
  authorizeLocalizationPost(context(), "translate-content");
  authorizeLocalizationPost(context(), "get-translations");
});

Deno.test("localization: legacy translate accepts targetLanguage and returns the mobile contract", async () => {
  const response = await translateContentHandler(
    new Request("https://local.test/api-v1-localization/translate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello", targetLanguage: "en-US" }),
    }),
    {},
  );
  assertEquals(response.status, 200);
  const payload = await response.json();
  assertEquals(payload.translatedText, "Hello");
  assertEquals(payload.sourceLanguage, "en");
  assertEquals(payload.targetLanguage, "en");
  assertEquals(payload.success, true);
});

Deno.test("localization: legacy translate reads targetLanguage for validation", async () => {
  const response = await translateContentHandler(
    new Request("https://local.test/api-v1-localization/translate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello", targetLanguage: "xx" }),
    }),
    {},
  );
  assertEquals(response.status, 400);
  assertEquals((await response.json()).error, "Unsupported locale: xx");
});

Deno.test("localization policy: a service route accepts the service key", () => {
  authorizeLocalizationPost(
    context({ authorization: "Bearer test-internal-secret" }),
    "process-queue",
  );
});

Deno.test("localization public lookup filters unpublished content", () => {
  const seen: Array<[string, boolean]> = [];
  const query = {
    eq(column: string, value: boolean) {
      seen.push([column, value]);
      return this;
    },
  };

  applyPublishedFilter(query, "post");
  applyPublishedFilter(query, "challenge");
  applyPublishedFilter(query, "forum_post");

  assertEquals(seen, [
    ["is_active", true],
    ["challenge_published", true],
    ["forum_published", true],
  ]);
});

Deno.test("localization handler request carries the parsed body without the consumed stream", async () => {
  const original = new Request(
    "https://local.test/api-v1-localization/translate-content",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": "16",
        authorization: "Bearer test-internal-secret",
      },
      body: '{"text":"hello"}',
    },
  );
  // Consume the original exactly as the shared factory does before routing.
  const parsed = await original.json();
  const rebuilt = rebuildHandlerRequest(original, parsed);

  assertEquals(rebuilt.method, "POST");
  assertEquals(rebuilt.url, original.url);
  assertEquals(
    rebuilt.headers.get("authorization"),
    "Bearer test-internal-secret",
  );
  assertEquals(rebuilt.headers.get("content-length"), null);
  assertEquals(await rebuilt.json(), { text: "hello" });
});
