/**
 * Golden-path contract — new edge functions must inherit the paved road.
 *
 * Validates the scaffold generator (scripts/new-edge-function.ts) emits
 * functions that wire createAPIHandler (logging, auth, validation, rate
 * limiting, observability) and ship a runnable test, so "new functions inherit
 * logging, auth, tests" is enforced in CI rather than by convention.
 * See supabase/functions/GOLDEN_PATH.md.
 */

import { assertEquals } from "@std/assert";
import { indexTs, normalizeName, scaffold, testTs } from "../../../scripts/new-edge-function.ts";

Deno.test("golden path: normalizeName enforces api-v1- kebab-case", () => {
  assertEquals(normalizeName("widgets"), "api-v1-widgets");
  assertEquals(normalizeName("api-v1-widgets"), "api-v1-widgets");
  assertEquals(normalizeName("  Food Search  "), "api-v1-food-search");
});

Deno.test("golden path: index wires createAPIHandler (inherits logging/auth)", () => {
  const src = indexTs("api-v1-widgets");
  assertEquals(src.includes("createAPIHandler"), true, "must use the handler factory");
  assertEquals(src.includes("Deno.serve"), true, "must serve via the factory");
  assertEquals(src.includes("requireAuth"), true, "must declare an auth stance");
  assertEquals(src.includes("rateLimit"), true, "must declare a rate limit");
  assertEquals(src.includes("../_shared/api-handler.ts"), true, "must import the shared handler");
});

Deno.test("golden path: scaffold ships handler, schema, and a test", () => {
  const files = Object.keys(scaffold("api-v1-widgets"));
  assertEquals(files.includes("api-v1-widgets/index.ts"), true);
  assertEquals(files.includes("api-v1-widgets/lib/schemas.ts"), true);
  assertEquals(files.includes("api-v1-widgets/lib/handlers/index.ts"), true);
  assertEquals(files.includes("__tests__/api-v1-widgets.test.ts"), true);
});

Deno.test("golden path: generated test exercises the handler + schema", () => {
  const src = testTs("api-v1-widgets");
  assertEquals(src.includes("Deno.test"), true, "must ship a runnable test");
  assertEquals(src.includes("handleExample"), true, "must exercise the handler");
  assertEquals(src.includes("exampleSchema"), true, "must exercise the schema");
});
