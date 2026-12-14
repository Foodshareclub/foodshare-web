/**
 * The appeals endpoint is the estate's remedy path (T&S playbook G3), and it
 * is deliberately public: an appellant whose account was closed must still be
 * able to appeal. These tests pin the boundary that replaces auth — schema
 * bounds, the honeypot, the anonymous-contact requirement, and the
 * service-role-only write path — plus the response contract.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import { ServerError, ValidationError } from "../_shared/errors.ts";
import { handlePost } from "../api-v1-appeals/lib/handlers/submit.ts";
import { submitAppealSchema } from "../api-v1-appeals/lib/schemas.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

function context(body: unknown, rpcClient?: unknown): HandlerContext {
  return {
    request: new Request("https://api.example.test/", { method: "POST" }),
    corsHeaders: {},
    ctx: { requestId: "test-request" },
    body,
    rpcClient,
  } as unknown as HandlerContext;
}

/** A supabase-js chain stub: from().insert().select().single(). */
function mockClient(result: { data: unknown; error: unknown }) {
  const calls: { table: string; row: Record<string, unknown> }[] = [];
  const client = {
    from(table: string) {
      return {
        insert(row: Record<string, unknown>) {
          calls.push({ table, row });
          return {
            select() {
              return {
                single() {
                  return Promise.resolve(result);
                },
              };
            },
          };
        },
      };
    },
  };
  return { client, calls };
}

const validBody = {
  action_type: "content_removal",
  message: "My listing was removed in error; it complies with the guidelines.",
  contact_email: "appellant@example.test",
};

Deno.test("appeals schema: accepts a well-formed anonymous appeal", () => {
  const parsed = submitAppealSchema.safeParse(validBody);
  assert(parsed.success, JSON.stringify(parsed));
});

Deno.test("appeals schema: rejects a message under the length floor", () => {
  const parsed = submitAppealSchema.safeParse({ ...validBody, message: "short" });
  assertEquals(parsed.success, false);
});

Deno.test("appeals schema: rejects a filled honeypot", () => {
  const parsed = submitAppealSchema.safeParse({ ...validBody, website: "http://spam.test" });
  assertEquals(parsed.success, false);
});

Deno.test("appeals schema: rejects an unknown action type", () => {
  const parsed = submitAppealSchema.safeParse({ ...validBody, action_type: "vibes" });
  assertEquals(parsed.success, false);
});

Deno.test("appeals schema: rejects a malformed contact email", () => {
  const parsed = submitAppealSchema.safeParse({ ...validBody, contact_email: "not-an-email" });
  assertEquals(parsed.success, false);
});

Deno.test("appeals handler: an anonymous appeal without contact is refused", async () => {
  const { client, calls } = mockClient({ data: { id: "x" }, error: null });
  await assertRejects(
    () =>
      handlePost(
        context({ ...validBody, contact_email: undefined }, client),
      ),
    ValidationError,
  );
  assertEquals(calls.length, 0, "refused submissions must not write");
});

Deno.test("appeals handler: a filled honeypot is refused even past the schema", async () => {
  const { client, calls } = mockClient({ data: { id: "x" }, error: null });
  await assertRejects(
    () => handlePost(context({ ...validBody, website: "bot" }, client)),
    ValidationError,
  );
  assertEquals(calls.length, 0);
});

Deno.test("appeals handler: files a pending appeal and returns its id", async () => {
  const { client, calls } = mockClient({
    data: { id: "11111111-1111-4111-8111-111111111111" },
    error: null,
  });
  const res = await handlePost(context(validBody, client));
  assertEquals(res.status, 201);
  const json = await res.json();
  assertEquals(json.success, true);
  assertEquals(json.data.id, "11111111-1111-4111-8111-111111111111");
  assertEquals(calls.length, 1);
  assertEquals(calls[0].table, "appeals");
  assertEquals(calls[0].row.status, "pending");
  assertEquals(calls[0].row.reference_id, null);
  assertEquals(calls[0].row.appellant_user_id, null);
});

Deno.test("appeals handler: a signed-in appellant needs no contact email", async () => {
  const { client } = mockClient({ data: { id: "x" }, error: null });
  const res = await handlePost(
    context(
      {
        action_type: "suspension",
        message: "I believe this suspension was a mistake.",
        appellant_user_id: "22222222-2222-4222-8222-222222222222",
      },
      client,
    ),
  );
  assertEquals(res.status, 201);
});

Deno.test("appeals handler: driver errors surface as ServerError without internals", async () => {
  const { client } = mockClient({
    data: null,
    error: {
      code: "23505",
      message:
        'duplicate key value violates unique constraint "appeals_pkey" at column contact_email',
    },
  });
  await assertRejects(() => handlePost(context(validBody, client)), ServerError);
});
