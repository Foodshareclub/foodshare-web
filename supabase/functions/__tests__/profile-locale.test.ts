import { assertEquals, assertRejects } from "@std/assert";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { handlePut, updateProfile } from "../api-v1-profile/lib/handlers/update-profile.ts";
import type { QueryParams } from "../api-v1-profile/lib/schemas.ts";

Deno.test("profile edits write stored name fields and retain an explicit volunteer preference", async () => {
  const calls: unknown[] = [];
  const query = {
    update: ({ updated_at, ...fields }: Record<string, unknown>) => {
      calls.push(fields, Number.isFinite(Date.parse(String(updated_at))));
      return query;
    },
    eq: (column: string, value: string) => {
      calls.push([column, value]);
      return query;
    },
    select: () => query,
    single: () =>
      Promise.resolve({
        data: {
          id: "signed-in-profile",
          first_name: "Ada",
          second_name: "Lovelace",
          is_volunteer: false,
        },
        error: null,
      }),
  };
  const context = {
    supabase: {
      from: (table: string) => {
        calls.push(table);
        return query;
      },
    },
    request: new Request("https://example.test/profile", { method: "PUT" }),
    corsHeaders: {},
    userId: "signed-in-profile",
    body: { name: "  Ada   Lovelace  ", isVolunteer: false },
  } as unknown as Parameters<typeof updateProfile>[0];

  const response = await updateProfile(context);
  assertEquals(response.status, 200);
  assertEquals(calls, [
    "profiles",
    { first_name: "Ada", second_name: "Lovelace", is_volunteer: false },
    true,
    ["id", "signed-in-profile"],
  ]);
  const { data } = await response.json();
  assertEquals(data.name, "Ada Lovelace");
  assertEquals(data.isVolunteer, false);
});

Deno.test("profile locale updates only the signed-in profile and accepts explicit null", async () => {
  const calls: unknown[] = [];
  const query = {
    update: (values: unknown) => {
      calls.push(values);
      return query;
    },
    eq: (column: string, value: string) => {
      calls.push([column, value]);
      return query;
    },
    select: () => query,
    single: () => Promise.resolve({ error: null }),
  };
  const context = {
    supabase: {
      from: (table: string) => {
        calls.push(table);
        return query;
      },
    },
    request: new Request("https://example.test/profile?action=locale", { method: "PUT" }),
    corsHeaders: {},
    query: { action: "locale" },
    userId: "signed-in-profile",
  } as unknown as HandlerContext<unknown, QueryParams>;

  for (const locale of ["zh-Hant-TW", null]) {
    calls.length = 0;
    const response = await handlePut({ ...context, body: { locale } });
    assertEquals(response.status, 200);
    assertEquals(calls, ["profiles", { preferred_locale: locale }, ["id", "signed-in-profile"]]);
  }

  calls.length = 0;
  for (const body of [{}, { locale: "es_MX" }, { locale: "es", userId: "other" }]) {
    await assertRejects(() => handlePut({ ...context, body }), Error, "canonical locale");
  }
  await assertRejects(
    () => handlePut({ ...context, userId: null, body: { locale: "es" } }),
    Error,
    "Authentication required",
  );
  assertEquals(calls, []);
});
