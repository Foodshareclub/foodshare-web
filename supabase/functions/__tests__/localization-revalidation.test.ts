import { assertEquals } from "@std/assert";
import { matchesTranslationETag } from "../api-v1-localization/handlers/translations.ts";

Deno.test("translation revalidation compares weak and strong ETags for GET", () => {
  assertEquals(matchesTranslationETag('W/"42"', '"42"'), true);
  assertEquals(matchesTranslationETag('"42"', 'W/"42"'), true);
  assertEquals(matchesTranslationETag('"old,tag", W/"42"', '"42"'), true);
  assertEquals(matchesTranslationETag("*", '"42"'), true);
  assertEquals(matchesTranslationETag('W/"41"', '"42"'), false);
  assertEquals(matchesTranslationETag('"old, W/"42""', '"42"'), false);
  assertEquals(matchesTranslationETag(null, '"42"'), false);
});
