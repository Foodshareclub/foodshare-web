/**
 * Notification webhook signatures cover exact bytes.
 *
 * Re-serializing the parsed body changes whitespace and key order, so a
 * valid provider signature fails. The route must select `ctx.rawBody` when
 * the API captures it.
 */

import { assert, assertEquals } from "@std/assert";
import { authenticate, selectWebhookBody } from "../api-v1-notifications/lib/auth.ts";

async function hmacSha256Hex(data: string, key: string): Promise<string> {
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

Deno.test("notification webhook: exact captured bytes, never a re-serialization", () => {
  const raw = '{"type": "email.delivered", "data": {}}';
  assertEquals(selectWebhookBody({ rawBody: raw }), raw);
  assertEquals(
    selectWebhookBody({}),
    "",
    "a missing capture must not become a newly serialized body",
  );
});

Deno.test("notification webhook: Resend signature needs the wire bytes", async () => {
  Deno.env.set("RESEND_WEBHOOK_SECRET", "test-resend-secret");

  const raw = '{"type": "email.delivered", "data": {"email_id": "abc"}}';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await hmacSha256Hex(
    `${timestamp}.${raw}`,
    "test-resend-secret",
  );
  const request = new Request("https://api.example.test/webhook/resend", {
    method: "POST",
    headers: { "resend-signature": `t=${timestamp},v1=${signature}` },
  });

  const exact = await authenticate(request, "webhook", "resend", raw);
  assertEquals(exact.authenticated, true);

  const reSerialized = JSON.stringify(JSON.parse(raw));
  assert(reSerialized !== raw, "precondition: the forms must differ");
  const reSerializedResult = await authenticate(
    request,
    "webhook",
    "resend",
    reSerialized,
  );
  assertEquals(reSerializedResult.authenticated, false);
});
