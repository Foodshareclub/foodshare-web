/**
 * AI kill-switch gate tests (t_e1ef9266, runbook F-1).
 *
 * Proves the acceptance-critical behavior of the feature-flag kill switches:
 *   1. flag OFF => generateListingCover refuses BEFORE any provider call
 *      (the capturing fetch proves no bytes left the process);
 *   2. a throwing flag check fails CLOSED (disabled), not open;
 *   3. flag OFF => generateCoverImage (HuggingFace path) refuses too — both
 *      primitives sit behind the same ai_cover_generation_enabled row;
 *   4. positive control: an injected enabled check reaches the provider;
 *   5. the helper itself honors the injected seam and fails closed on throw.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { generateListingCover } from "../api-v1-products/lib/listing-cover-generation.ts";
import { generateCoverImage } from "../_shared/generate-cover-image.ts";
import { isAiFeatureEnabled } from "../_shared/ai-kill-switch.ts";
import { ServiceUnavailableError } from "../_shared/errors.ts";

const testKey = ["test", "key"].join("-");

const input = {
  title: "Camping stove",
  description: "Portable stove for camp",
  postType: "things",
  images: [],
};

Deno.test("kill switch off: generateListingCover refuses before any provider call", async () => {
  const providerCalls: string[] = [];
  await assertRejects(
    () =>
      generateListingCover(input, {
        apiKey: testKey,
        killSwitchCheck: async () => false,
        fetch: ((url: string) => {
          providerCalls.push(String(url));
          return Promise.resolve(Response.json({ data: [{ url: "https://x.test/a.png" }] }));
        }) as typeof fetch,
      }),
    ServiceUnavailableError,
  );
  assertEquals(providerCalls.length, 0, "provider was called with the kill switch off");
});

Deno.test("kill switch check throwing fails closed", async () => {
  await assertRejects(
    () =>
      generateListingCover(input, {
        apiKey: testKey,
        killSwitchCheck: async () => {
          throw new Error("flag system down");
        },
      }),
    ServiceUnavailableError,
  );
});

Deno.test("kill switch off: generateCoverImage refuses (HuggingFace path)", async () => {
  await assertRejects(
    () => generateCoverImage(input, { killSwitchCheck: async () => false }),
    ServiceUnavailableError,
  );
});

Deno.test("positive control: enabled check reaches the provider", async () => {
  const result = await generateListingCover(input, {
    apiKey: testKey,
    killSwitchCheck: async () => true,
    fetch: (() =>
      Promise.resolve(
        Response.json({ data: [{ url: "https://images.example.org/ok.png?token=fixture" }] }),
      )) as typeof fetch,
  });
  assertEquals(result.model, "glm-image");
});

Deno.test("helper: injected seam decides, throws fail closed", async () => {
  assertEquals(await isAiFeatureEnabled("ai_moderation_enabled", async () => true), true);
  assertEquals(await isAiFeatureEnabled("ai_moderation_enabled", async () => false), false);
  assertEquals(
    await isAiFeatureEnabled(
      "ai_moderation_enabled",
      async () => {
        throw new Error("down");
      },
    ),
    false,
  );
});
