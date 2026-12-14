/**
 * Destructive localization routes are not public.
 *
 * `/update` rewrites live UI strings, and `/ui-batch-translate` can spend LLM
 * budget and apply generated text to the translations table. Both must refuse
 * an anonymous caller before reading the body or opening a database client.
 */

import { assertRejects } from "@std/assert";
import { ForbiddenError } from "../_shared/errors.ts";
import updateHandler from "../api-v1-localization/handlers/update.ts";
import uiBatchTranslateHandler from "../api-v1-localization/handlers/ui-batch-translate.ts";

function anonymousPost(path: string): Request {
  return new Request(`https://api.example.test/api-v1-localization/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
}

Deno.test("localization: anonymous update is rejected", async () => {
  await assertRejects(
    () => updateHandler(anonymousPost("update"), {}),
    ForbiddenError,
  );
});

Deno.test("localization: anonymous UI batch translation is rejected", async () => {
  await assertRejects(
    () => uiBatchTranslateHandler(anonymousPost("ui-batch-translate"), {}),
    ForbiddenError,
  );
});
