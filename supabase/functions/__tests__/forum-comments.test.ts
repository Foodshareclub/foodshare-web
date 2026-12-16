import { assertEquals, assertStringIncludes } from "@std/assert";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerContext } from "../_shared/api-handler.ts";
import { getComments } from "../api-v1-forum/lib/comments.ts";
import { createMockRequest } from "./test-utils.ts";

Deno.test("forum comments embed profiles through the real foreign key", async () => {
  let selectQuery = "";
  const supabase = {
    from(table: string) {
      assertEquals(table, "comments");
      return {
        select(query: string) {
          selectQuery = query;
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        range() {
          return Promise.resolve({ data: [], error: null });
        },
      };
    },
  } as unknown as SupabaseClient;

  const request = createMockRequest({
    method: "GET",
    path: "/functions/v1/api-v1-forum",
    searchParams: { action: "comments", id: "426", limit: "50", offset: "0" },
  });
  const ctx = {
    request,
    userId: null,
    supabase,
    query: { action: "comments", id: "426", limit: "50", offset: "0" },
    corsHeaders: {},
  } as unknown as HandlerContext;

  const response = await getComments(ctx);

  assertEquals(response.status, 200);
  assertStringIncludes(selectQuery, "profiles!comments_user_id_profiles_fkey");
  assertEquals(selectQuery.includes("comments_user_id_fkey"), false);
});

Deno.test("forum POST route keeps view public and requires auth for other actions", async () => {
  const source = await Deno.readTextFile(
    new URL("../api-v1-forum/index.ts", import.meta.url),
  );
  assertStringIncludes(source, 'if (query.action !== "view" && !ctx.userId)');
  const postBlock = source.slice(
    source.indexOf("    POST: {"),
    source.indexOf("    PUT: {"),
  );
  assertStringIncludes(postBlock, "handler: handlePost");
  assertStringIncludes(postBlock, "requireAuth: false");
});
