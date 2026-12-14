/**
 * Notification service auth must not trust the Host header.
 *
 * A caller controls `Host`. Treating `Host: kong` or `Host: localhost` as
 * proof of an internal request let anyone call service-mode routes
 * (`/digest/process`, service triggers) without a credential.
 */

import { assertEquals } from "@std/assert";
import { authenticate } from "../api-v1-notifications/lib/auth.ts";

function requestWith(headers: Record<string, string>): Request {
  // `authenticateService` only reads headers. A plain object keeps the test
  // independent of fetch's forbidden-request-header rules for `Host`.
  return { headers: new Headers(headers) } as unknown as Request;
}

Deno.test("notification service auth: Host header is not a credential", async () => {
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  Deno.env.set("INTERNAL_SERVICE_SECRET", "test-internal-secret");

  for (const host of ["kong", "localhost", "127.0.0.1", "api.foodshare.club"]) {
    const result = await authenticate(requestWith({ host }), "service");
    assertEquals(
      result.authenticated,
      false,
      `Host ${host} must not authenticate a service request`,
    );
  }
});

Deno.test("notification service auth: the internal secret still works", async () => {
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  Deno.env.set("INTERNAL_SERVICE_SECRET", "test-internal-secret");

  const result = await authenticate(
    requestWith({ authorization: "Bearer test-internal-secret" }),
    "service",
  );
  assertEquals(result.authenticated, true);
});
