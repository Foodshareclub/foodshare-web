import { assertEquals } from "./test-utils.ts";
import { sendApns } from "../api-v1-notifications/lib/providers/apns.ts";

Deno.test("APNs binds notification ownership to the registered device", async () => {
  const key = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", key.privateKey));
  const environment = {
    APNS_KEY_ID: "contract-key",
    APNS_TEAM_ID: "contract-team",
    APNS_ENVIRONMENT: "production",
    APNS_PRIVATE_KEY: "-----BEGIN PRIVATE " + "KEY-----" +
      `\n${btoa(String.fromCharCode(...der))}\n` +
      "-----END PRIVATE " + "KEY-----",
  };
  const previous = Object.fromEntries(
    Object.keys(environment).map((key) => [key, Deno.env.get(key)]),
  );
  const originalFetch = globalThis.fetch;
  let requestBody: Record<string, unknown> | undefined;
  globalThis.fetch = (url, init) => {
    assertEquals(String(url), "https://api.push.apple.com/3/device/test-device");
    requestBody = JSON.parse(String(init?.body));
    return Promise.resolve(new Response(null, { headers: { "apns-id": "test-id" } }));
  };
  try {
    for (const [key, value] of Object.entries(environment)) Deno.env.set(key, value);
    const result = await sendApns(
      { profile_id: "registered-owner", token: "test-device", platform: "ios" },
      {
        title: "Message",
        body: "You have a message",
        type: "new_message",
        data: { recipient_profile_id: "incorrect-owner" },
      },
    );
    assertEquals(result.success, true);
    assertEquals(requestBody?.recipient_profile_id, "registered-owner");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
