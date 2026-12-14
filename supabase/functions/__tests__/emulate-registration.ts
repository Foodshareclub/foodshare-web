/**
 * Registration & Verification Emulation Script
 *
 * Intercepts Telegram API requests and prints the exact rendered HTML
 * notifications that are delivered to admins for registration and verification events.
 */

import {
  handleTriggerNewUser,
  handleTriggerUserVerified,
} from "../api-v1-notifications/lib/handlers/triggers.ts";
import type { NotificationContext } from "../api-v1-notifications/lib/types.ts";

if (import.meta.main) {
  // Set dummy bot token so telegram-client doesn't throw on missing env var
  Deno.env.set("TELEGRAM_BOT_TOKEN", "123456789:ABCdefGHIjklMNOpqrsTUVwxyz");
  Deno.env.set("ADMIN_CHAT_ID", "-1001234567890");

  // Intercept fetch calls to api.telegram.org and log formatted Telegram messages
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    if (urlStr.includes("ipwho.is")) {
      return new Response(
        JSON.stringify({
          success: true,
          latitude: 34.0522,
          longitude: -118.2437,
          city: "Los Angeles",
          region: "California",
          country: "United States",
          country_code: "US",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (urlStr.includes("api.telegram.org") && init?.body) {
      try {
        const payload = JSON.parse(init.body as string);
        console.log("\n📲 [TELEGRAM API INTERCEPTED PAYLOAD]");
        console.log(`Chat ID: ${payload.chat_id}`);
        console.log("Parse Mode:", payload.parse_mode || "HTML");
        console.log("\n--- MESSAGE CONTENT BEGIN ---");
        console.log(payload.text);
        console.log("--- MESSAGE CONTENT END ---\n");
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: 999 } }),
          {
            status: 200,
          },
        );
      } catch {
        // Fallback if body parsing fails
      }
    }
    return originalFetch(input, init);
  };

  const iPhoneUserAgent =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

  // Mirrors auth.users.raw_user_meta_data for each emulated registration.
  const signupMetadata: Record<string, Record<string, unknown>> = {
    "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d": {
      signup_client: {
        platform: "web",
        user_agent: iPhoneUserAgent,
        ip: "203.0.113.10",
        language: "en-US",
      },
      signup_location: {
        latitude: 34.0522,
        longitude: -118.2437,
        city: "Los Angeles",
        region: "California",
        country: "United States",
        country_code: "US",
        source: "ip_geolocation",
      },
    },
    "c3d4e5f6-a7b8-4901-9234-56789abcdef0": {
      name: "Jordan Lee",
      signup_location: {
        latitude: 38.7223,
        longitude: -9.1393,
        city: "Lisbon",
        country: "Portugal",
        country_code: "PT",
        source: "ip_geolocation",
      },
    },
  };

  const mockContext: NotificationContext = {
    requestId: "emu-req-100",
    supabase: {
      auth: {
        admin: {
          getUserById: (id: string) =>
            Promise.resolve({
              data: { user: { user_metadata: signupMetadata[id] ?? {} } },
              error: null,
            }),
        },
      },
    } as any,
  };

  console.log(
    "===============================================================================",
  );
  console.log(
    "             EMULATING FOODSHARE USER REGISTRATION & VERIFICATION             ",
  );
  console.log(
    "===============================================================================\n",
  );

  // Scenario 1: New Registration from Web / Mobile App
  console.log("👉 SCENARIO 1: User Registration via Web / Mobile App");
  const webUserPayload = {
    record: {
      id: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      first_name: "Sarah",
      second_name: "Connor",
      email: "sarah.connor@foodshare.club",
      email_verified: false,
      created_time: "2026-07-24T08:30:00.000Z",
      onboarding_completed: false,
    },
  };
  await handleTriggerNewUser(webUserPayload, mockContext);

  console.log(
    "-------------------------------------------------------------------------------",
  );

  // Scenario 2: New Registration from Telegram Bot
  console.log("👉 SCENARIO 2: User Registration via Telegram Bot");
  const tgUserPayload = {
    record: {
      id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      first_name: "Alex",
      nickname: "alex_eco",
      telegram_id: 987654321,
      email: "alex.eco@foodshare.club",
      email_verified: false,
      created_time: "2026-07-24T08:30:15.000Z",
      onboarding_completed: false,
    },
  };
  await handleTriggerNewUser(tgUserPayload, mockContext);

  console.log(
    "-------------------------------------------------------------------------------",
  );

  // Scenario 3: SSO signup where only metadata carries the full name
  console.log(
    "👉 SCENARIO 3: SSO Registration with Name + Location Only in Metadata",
  );
  const ssoUserPayload = {
    record: {
      id: "c3d4e5f6-a7b8-4901-9234-56789abcdef0",
      email: "jordan.lee@foodshare.club",
      email_verified: true,
      created_time: "2026-07-24T08:31:00.000Z",
    },
  };
  await handleTriggerNewUser(ssoUserPayload, mockContext);

  console.log(
    "-------------------------------------------------------------------------------",
  );

  // Scenario 4: Email Verification Completed
  console.log("👉 SCENARIO 4: User Email Verification Confirmed");
  const verifiedUserPayload = {
    record: {
      id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      first_name: "Alex",
      nickname: "alex_eco",
      telegram_id: 987654321,
      email: "alex.eco@foodshare.club",
      email_verified: true,
    },
  };
  await handleTriggerUserVerified(verifiedUserPayload, mockContext);

  console.log(
    "===============================================================================",
  );
  console.log(
    "                          EMULATION COMPLETE                                   ",
  );
  console.log(
    "===============================================================================",
  );
}
