/**
 * Registration Notification Trigger Tests
 *
 * Tests for handleTriggerNewUser in api-v1-notifications/lib/handlers/triggers.ts
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  handleTrigger,
  handleTriggerNewUser,
  handleTriggerUserVerified,
  isRegistrationDeliveryProbe,
  isSyntheticRegistration,
  renderNewUserTelegramMessage,
} from "../api-v1-notifications/lib/handlers/triggers.ts";
import { getLocationFromIP, ipApiCircuitBreaker } from "../api-v1-geocoding/lib/geocoding.ts";
import { getClientIp } from "../_shared/request-ip.ts";
import {
  clearOAuthSignupContext,
  fetchOAuthSignupContext,
  fetchRegistrationAuthData,
  fetchRegistrationMetadata,
  hasSignupClientMetadata,
  mergeOAuthSignupContext,
  modelFromUserAgent,
  needsOAuthSignupContext,
  parseUserAgent,
  resolveRegistrationDevice,
  resolveRegistrationLocation,
  resolveRegistrationName,
  scrubRegistrationSecrets,
} from "../api-v1-notifications/lib/registration.ts";
import type { NotificationContext } from "../api-v1-notifications/lib/types.ts";

const mockContext: NotificationContext = {
  requestId: "test-request-id",
  supabase: {} as any,
};

Deno.test("handleTriggerNewUser: missing record data returns error", async () => {
  const result = await handleTriggerNewUser(null, mockContext);
  assertEquals(result.success, false);
  assertEquals(result.error, "Missing record data");
});

Deno.test("handleTrigger: canary acknowledges without sending a notification", async () => {
  const result = await handleTrigger("canary", {}, mockContext);
  assertEquals(result, { success: true, message: "Canary acknowledged" });
});

Deno.test("handleTriggerNewUser: synthetic registration is deleted immediately and never notified", async () => {
  const deleted: string[] = [];
  const ctx: NotificationContext = {
    requestId: "test-synthetic-delete",
    supabase: {
      auth: {
        admin: {
          deleteUser: async (id: string) => {
            deleted.push(id);
            return { error: null };
          },
        },
      },
    } as unknown as NotificationContext["supabase"],
  };
  const result = await handleTriggerNewUser(
    {
      record: {
        id: "user-synthetic-1",
        email: "notif-e2e-t88511c6f@simulator.amazonses.com",
        email_verified: true,
        created_time: "2026-12-28T07:58:28Z",
      },
    },
    ctx,
  );
  assertEquals(result.success, true);
  assertEquals(deleted, ["user-synthetic-1"]);
});

Deno.test("handleTriggerNewUser: parses Web/App profile payload correctly", async () => {
  const payload = {
    record: {
      id: "user-uuid-1",
      first_name: "Alice",
      second_name: "Smith",
      email: "alice@example.com",
      email_verified: true,
      created_time: "2026-07-24T12:00:00Z",
    },
  };

  const result = await handleTriggerNewUser(payload, mockContext);
  // Without ADMIN_CHAT_ID set, sendMessage returns null, resulting in success: false but parsed cleanly
  assertEquals(typeof result.success, "boolean");
});

Deno.test("handleTriggerNewUser: parses Telegram Bot profile payload correctly", async () => {
  const payload = {
    record: {
      id: "user-uuid-2",
      first_name: "Bob",
      nickname: "bob_telegram",
      telegram_id: 987654321,
      email: "bob@example.com",
      email_verified: false,
      created_time: "2026-07-24T12:00:00Z",
    },
  };

  const result = await handleTriggerNewUser(payload, mockContext);
  assertEquals(typeof result.success, "boolean");
});

Deno.test("handleTriggerNewUser: parses nested Supabase trigger payload correctly", async () => {
  const payload = {
    record: {
      record: {
        id: "user-uuid-3",
        first_name: "Charlie",
        email: "charlie@example.com",
        created_time: "2026-07-24T12:00:00Z",
      },
    },
  };

  const result = await handleTriggerNewUser(payload, mockContext);
  assertEquals(typeof result.success, "boolean");
});

Deno.test("handleTriggerUserVerified: handles missing record gracefully", async () => {
  const result = await handleTriggerUserVerified(null, mockContext);
  assertEquals(result.success, false);
  assertEquals(result.error, "Missing record data");
});

Deno.test("handleTriggerUserVerified: parses verified user profile correctly", async () => {
  const payload = {
    record: {
      id: "user-uuid-4",
      first_name: "Dave",
      email: "dave@example.com",
      telegram_id: 554433221,
      email_verified: true,
    },
  };

  const result = await handleTriggerUserVerified(payload, mockContext);
  assertEquals(typeof result.success, "boolean");
});

Deno.test("handleTriggerUserVerified: synthetic probe email is suppressed without sending", async () => {
  const originalFetch = globalThis.fetch;
  let telegramCalls = 0;
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    if (url.includes("api.telegram.org")) {
      telegramCalls++;
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      status: 200,
    });
  };
  try {
    const result = await handleTriggerUserVerified(
      {
        record: {
          id: "user-synthetic-verified-1",
          email: "success+signup-web-capture-20261230120000@simulator.amazonses.com",
          email_verified: true,
        },
      },
      mockContext,
    );
    assertEquals(result, {
      success: true,
      message: "Probe user verification — admin notification suppressed",
    });
    assertEquals(telegramCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// =============================================================================
// Registration enrichment (full name, device, approximate location)
// =============================================================================

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const IPAD_UA =
  "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const WINDOWS_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

Deno.test("registration name: profile, metadata and nickname fallbacks", () => {
  assertEquals(
    resolveRegistrationName({ id: "1", first_name: "Sarah", second_name: "Connor" }),
    "Sarah Connor",
  );
  assertEquals(
    resolveRegistrationName({ id: "1", first_name: "Sarah" }, { last_name: "Connor" }),
    "Sarah Connor",
  );
  assertEquals(
    resolveRegistrationName({ id: "1" }, { name: "Grace Hopper" }),
    "Grace Hopper",
  );
  assertEquals(
    resolveRegistrationName({ id: "1", nickname: "neo" }),
    "neo",
  );
  assertEquals(resolveRegistrationName({ id: "1" }), "New User");
});

Deno.test("user agent parser: mobile, tablet, desktop and bot", () => {
  assertEquals(parseUserAgent(IPHONE_UA), {
    os: "iOS",
    browser: "Safari",
    app: null,
    deviceType: "Mobile",
  });
  assertEquals(parseUserAgent(ANDROID_UA), {
    os: "Android",
    browser: "Chrome",
    app: null,
    deviceType: "Mobile",
  });
  assertEquals(parseUserAgent(IPAD_UA), {
    os: "iPadOS",
    browser: "Safari",
    app: null,
    deviceType: "Tablet",
  });
  assertEquals(parseUserAgent(MAC_UA), {
    os: "macOS",
    browser: "Safari",
    app: null,
    deviceType: "Desktop",
  });
  const nativeApp = parseUserAgent("FoodShare/1.4.0 (Android 14; Pixel 8)");
  assertEquals(nativeApp.app, "FoodShare 1.4.0");
  assertEquals(nativeApp.deviceType, "Mobile");
  const androidTablet = parseUserAgent(
    "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  );
  assertEquals(androidTablet.deviceType, "Tablet");
  const nativeTablet = parseUserAgent("FoodShare/9.9.9 (Android 14; SM-X710)");
  assertEquals(nativeTablet.app, "FoodShare 9.9.9");
  assertEquals(nativeTablet.deviceType, "Tablet");
  const windowsPhone = parseUserAgent(
    "Mozilla/5.0 (Windows Phone 10.0; Android 6.0; Microsoft; Lumia 950 XL Dual SIM) AppleWebKit/537.36 (KHTML, like Gecko) Edge/15.15063 Mobile Safari/537.36",
  );
  assertEquals(windowsPhone.os, "Windows Phone");
  assertEquals(windowsPhone.deviceType, "Mobile");
  assertEquals(parseUserAgent("TelegramBot (like TwitterBot)").deviceType, "Bot");
});

Deno.test("registration device: client metadata, model and Telegram bot", () => {
  assertEquals(modelFromUserAgent(IPHONE_UA), "iPhone");
  assertEquals(modelFromUserAgent(IPAD_UA), "iPad");
  assertEquals(modelFromUserAgent(ANDROID_UA), "Pixel 8");
  assertEquals(modelFromUserAgent(MAC_UA), null);
  const reducedAndroidUa =
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
  assertEquals(modelFromUserAgent(reducedAndroidUa), null);
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: { platform: "web", user_agent: reducedAndroidUa },
    }),
    {
      label: "Android · Chrome",
      client: "Chrome",
      os: "Android",
      deviceType: "Mobile",
      userAgent: reducedAndroidUa,
    },
  );

  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: { platform: "web", user_agent: IPHONE_UA },
    }),
    {
      label: "iPhone · Safari",
      client: "Safari",
      os: "iOS",
      deviceType: "Mobile",
      userAgent: IPHONE_UA,
    },
  );
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: { device_model: "Pixel 8", user_agent: ANDROID_UA },
    }),
    {
      label: "Pixel 8 · Chrome",
      client: "Chrome",
      os: "Android",
      deviceType: "Mobile",
      userAgent: ANDROID_UA,
    },
  );
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: { platform: "android", app_version: "2.0" },
    }),
    {
      label: "Android · FoodShare 2.0",
      client: "FoodShare 2.0",
      os: "Android",
      deviceType: "Mobile",
      userAgent: null,
    },
  );
  // Native clients send the model and app version, but no IP or User-Agent;
  // the Kong gateway adds those missing fields before this resolver runs.
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        platform: "ios",
        app_version: "2.0",
        device_model: "iPhone 15 Pro",
      },
    }),
    {
      label: "iPhone 15 Pro · FoodShare 2.0",
      client: "FoodShare 2.0",
      os: "iOS",
      deviceType: "Mobile",
      userAgent: null,
    },
  );
  // Native HTTP libraries send their own User-Agent. Explicit native metadata
  // still identifies the FoodShare client and prevents a Bot classification.
  const okhttpUa = "okhttp/4.12.0";
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        platform: "android",
        app_version: "2.3.0",
        device_model: "Pixel 8",
        user_agent: okhttpUa,
      },
    }),
    {
      label: "Pixel 8 · FoodShare 2.3.0",
      client: "FoodShare 2.3.0",
      os: "Android",
      deviceType: "Mobile",
      userAgent: okhttpUa,
    },
  );
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        platform: "app",
        app_version: "2.0",
        device_model: "Pixel 8",
        user_agent: okhttpUa,
      },
    }),
    {
      label: "Pixel 8 · FoodShare 2.0",
      client: "FoodShare 2.0",
      os: null,
      deviceType: "Mobile",
      userAgent: okhttpUa,
    },
  );
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        app_version: "2.0",
        device_model: "Pixel 8",
        user_agent: okhttpUa,
      },
    }),
    {
      label: "Pixel 8 · FoodShare 2.0",
      client: "FoodShare 2.0",
      os: null,
      deviceType: "Mobile",
      userAgent: okhttpUa,
    },
  );
  const genericNative = resolveRegistrationDevice({ id: "1" }, {
    signup_client: {
      platform: "app",
      app_version: "2.0",
      user_agent: okhttpUa,
    },
  });
  assertEquals(genericNative.client, "FoodShare 2.0");
  assertEquals(genericNative.deviceType, "Unknown");
  const cfNetworkUa = "FoodShare/9.9.9 CFNetwork/1496.0.7 Darwin/23.4.0";
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        platform: "ios",
        app_version: "9.9.9",
        device_model: "iPhone 15 Pro",
        user_agent: cfNetworkUa,
      },
    }),
    {
      label: "iPhone 15 Pro · FoodShare 9.9.9",
      client: "FoodShare 9.9.9",
      os: "iOS",
      deviceType: "Mobile",
      userAgent: cfNetworkUa,
    },
  );
  const gatewayUa = "FoodShare/9.9.9 (iPhone; iOS 17.5; Scale/3.00)";
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        platform: "ios",
        app_version: "9.9.9",
        device_model: "iPhone 15 Pro",
        user_agent: gatewayUa,
        ip: "8.8.8.8",
        source: "gateway",
      },
    }),
    {
      label: "iPhone 15 Pro · FoodShare 9.9.9",
      inferred: true,
      client: "FoodShare 9.9.9",
      os: "iOS",
      deviceType: "Mobile",
      userAgent: gatewayUa,
    },
  );
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        platform: "app",
        source: "gateway",
        user_agent: gatewayUa,
        ip: "8.8.8.8",
      },
    }),
    {
      label: "iPhone · FoodShare 9.9.9",
      inferred: true,
      client: "FoodShare 9.9.9",
      os: "iOS",
      deviceType: "Mobile",
      userAgent: gatewayUa,
    },
  );
  const tabletUa = "FoodShare/9.9.9 (Android 14; SM-X710)";
  assertEquals(
    resolveRegistrationDevice({ id: "1" }, {
      signup_client: {
        platform: "android",
        app_version: "9.9.9",
        device_model: "SM-X710",
        user_agent: tabletUa,
      },
    }),
    {
      label: "SM-X710 · FoodShare 9.9.9",
      client: "FoodShare 9.9.9",
      os: "Android",
      deviceType: "Tablet",
      userAgent: tabletUa,
    },
  );
  // Client-supplied metadata can carry line breaks; the raw User-Agent is
  // flattened so it cannot add spoofed lines to the admin message.
  const multilineUa = "Mozilla/5.0 (X11; Linux x86_64)\n🌍 Location: Mars\r\tTail";
  const sanitizedUa = resolveRegistrationDevice({ id: "1" }, {
    signup_client: { platform: "web", user_agent: multilineUa },
  });
  assertEquals(
    sanitizedUa.userAgent,
    "Mozilla/5.0 (X11; Linux x86_64) 🌍 Location: Mars Tail",
  );
  assertEquals(sanitizedUa.label, "Linux");
  assertEquals(sanitizedUa.deviceType, "Desktop");
  assertEquals(
    resolveRegistrationDevice({ id: "1", telegram_id: 987654321 }),
    {
      label: "Telegram bot",
      client: "Telegram bot",
      os: null,
      deviceType: "Bot",
      userAgent: null,
    },
  );
  assertEquals(resolveRegistrationDevice({ id: "1" }), {
    label: "Unknown device (not reported)",
    client: null,
    os: null,
    deviceType: "Unknown",
    userAgent: null,
  });
});

Deno.test("registration location: stored metadata, coordinates and IP fallback", async () => {
  const stored = await resolveRegistrationLocation({
    signup_location: {
      latitude: 52.52,
      longitude: 13.405,
      city: "Berlin",
      country: "Germany",
      country_code: "DE",
      source: "ip_geolocation",
    },
  }, {
    lookup: () => {
      throw new Error("stored location must not trigger an IP lookup");
    },
  });
  assertEquals(stored, {
    label: "Berlin, Germany",
    kind: "region",
    source: "signup_metadata",
    city: "Berlin",
    region: null,
    country: "Germany",
    countryCode: "DE",
    coordinates: { latitude: 52.52, longitude: 13.4 },
    sourceDetail: "ip_geolocation",
    precision: "approximate",
    accuracyMeters: null,
  });

  const countryOnly = await resolveRegistrationLocation({
    signup_location: { country_code: "DE" },
  });
  assertEquals(countryOnly, {
    label: "DE",
    kind: "region",
    source: "signup_metadata",
    city: null,
    region: null,
    country: null,
    countryCode: "DE",
    coordinates: null,
    sourceDetail: null,
    precision: "approximate",
    accuracyMeters: null,
  });

  const coordinates = await resolveRegistrationLocation({
    signup_location: { latitude: 34.0522, longitude: -118.2437 },
  });
  assertEquals(coordinates, {
    label: "34.05, -118.24",
    kind: "coordinates",
    source: "signup_metadata",
    city: null,
    region: null,
    country: null,
    countryCode: null,
    coordinates: { latitude: 34.05, longitude: -118.24 },
    sourceDetail: null,
    precision: "approximate",
    accuracyMeters: null,
  });

  const lookedUp = await resolveRegistrationLocation({
    signup_client: { ip: "8.8.8.8" },
  }, {
    requestId: "req-1",
    lookup: (ip, requestId) => {
      assertEquals(ip, "8.8.8.8");
      assertEquals(requestId, "req-1");
      return Promise.resolve({
        latitude: 37.386,
        longitude: -122.0838,
        city: "Mountain View",
        region: "California",
        country: "United States",
        countryCode: "US",
      });
    },
  });
  assertEquals(lookedUp, {
    label: "Mountain View, California, United States",
    kind: "region",
    source: "ip_lookup",
    city: "Mountain View",
    region: "California",
    country: "United States",
    countryCode: "US",
    coordinates: { latitude: 37.39, longitude: -122.08 },
    sourceDetail: null,
    precision: "approximate",
    accuracyMeters: null,
  });

  // Zero is a valid coordinate pair; a coordinates-only lookup still carries
  // explicit unavailable markers for the missing place fields.
  const zeroCoordinates = await resolveRegistrationLocation({
    signup_client: { ip: "8.8.8.8" },
  }, {
    lookup: () => Promise.resolve({ latitude: 0, longitude: 0 }),
  });
  assertEquals(zeroCoordinates, {
    label: "0.00, 0.00",
    kind: "coordinates",
    source: "ip_lookup",
    city: null,
    region: null,
    country: null,
    countryCode: null,
    coordinates: { latitude: 0, longitude: 0 },
    sourceDetail: null,
    precision: "approximate",
    accuracyMeters: null,
  });

  // Web signups run on the Next server, so the browser IP captured by the
  // signup action is more accurate than the server IP.
  const webPrecedence = await resolveRegistrationLocation({
    signup_client: { platform: "web", ip: "8.8.8.8" },
    signup_location: { city: "Ashburn", country: "United States" },
  }, {
    lookup: () =>
      Promise.resolve({
        latitude: 37.386,
        longitude: -122.0838,
        city: "Mountain View",
        region: "California",
        country: "United States",
        countryCode: "US",
      }),
  });
  assertEquals(webPrecedence?.label, "Mountain View, California, United States");
  assertEquals(webPrecedence?.source, "ip_lookup");

  // Native clients can send their own signup_location; it is used without
  // another lookup.
  const nativePrecedence = await resolveRegistrationLocation({
    signup_client: { platform: "ios", ip: "8.8.8.8" },
    signup_location: { city: "Berlin", country: "Germany" },
  }, {
    lookup: () => {
      throw new Error("native stored location must win over a second lookup");
    },
  });
  assertEquals(nativePrecedence, {
    label: "Berlin, Germany",
    kind: "region",
    source: "signup_metadata",
    city: "Berlin",
    region: null,
    country: "Germany",
    countryCode: null,
    coordinates: null,
    sourceDetail: null,
    precision: "approximate",
    accuracyMeters: null,
  });

  assertEquals(
    await resolveRegistrationLocation({}, {
      lookup: () => Promise.resolve(null),
    }),
    null,
  );
  assertEquals(
    await resolveRegistrationLocation({ signup_client: { ip: "8.8.8.8" } }, {
      lookup: () => Promise.resolve(null),
    }),
    null,
  );
});

Deno.test("registration location: device coordinates stay close and win over web IP lookup", async () => {
  const webDevice = await resolveRegistrationLocation({
    signup_client: { platform: "web", ip: "8.8.8.8" },
    signup_location: {
      latitude: 52.520008,
      longitude: 13.404954,
      city: "Berlin",
      country: "Germany",
      country_code: "DE",
      source: "browser_geolocation",
      accuracy_m: 15.4,
    },
  }, {
    lookup: () => {
      throw new Error("device location must win over a web IP lookup");
    },
  });
  assertEquals(webDevice, {
    label: "Berlin, Germany",
    kind: "region",
    source: "signup_metadata",
    city: "Berlin",
    region: null,
    country: "Germany",
    countryCode: "DE",
    coordinates: { latitude: 52.52, longitude: 13.405 },
    sourceDetail: "browser_geolocation",
    precision: "device",
    accuracyMeters: 15.4,
  });

  const coordinatesOnly = await resolveRegistrationLocation({
    signup_client: { platform: "android" },
    signup_location: {
      latitude: 37.774929,
      longitude: -122.419416,
      source: "device_gps",
      accuracy: 6,
    },
  });
  assertEquals(coordinatesOnly, {
    label: "37.7749, -122.4194",
    kind: "coordinates",
    source: "signup_metadata",
    city: null,
    region: null,
    country: null,
    countryCode: null,
    coordinates: { latitude: 37.7749, longitude: -122.4194 },
    sourceDetail: "device_gps",
    precision: "device",
    accuracyMeters: 6,
  });
});

Deno.test("registration location: gateway IP wins for native, browser IP wins for web", async () => {
  const native = await resolveRegistrationLocation({
    signup_client: {
      platform: "ios",
      ip: "8.8.8.8",
      gateway_ip: "1.1.1.1",
    },
  }, {
    lookup: (ip) => {
      assertEquals(ip, "1.1.1.1");
      return Promise.resolve({
        latitude: -33.8688,
        longitude: 151.2093,
        city: "Sydney",
        country: "Australia",
        countryCode: "AU",
      });
    },
  });
  assertEquals(native, {
    label: "Sydney, Australia",
    kind: "region",
    source: "ip_lookup",
    city: "Sydney",
    region: null,
    country: "Australia",
    countryCode: "AU",
    coordinates: { latitude: -33.87, longitude: 151.21 },
    sourceDetail: null,
    precision: "approximate",
    accuracyMeters: null,
  });

  let calls = 0;
  await resolveRegistrationLocation({
    signup_client: {
      platform: "web",
      ip: "8.8.8.8",
      gateway_ip: "1.1.1.1",
    },
  }, {
    lookup: (ip) => {
      calls += 1;
      assertEquals(ip, "8.8.8.8");
      return Promise.resolve(null);
    },
  });
  await resolveRegistrationLocation({
    signup_client: { platform: "web", gateway_ip: "1.1.1.1" },
  }, {
    lookup: (ip) => {
      calls += 1;
      assertEquals(ip, "1.1.1.1");
      return Promise.resolve(null);
    },
  });
  assertEquals(calls, 2);
});

Deno.test("registration location: private and non-public IPs skip before any provider call", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.reject(new Error("unexpected geolocation fetch"));
  }) as typeof fetch;

  try {
    const blocked = [
      "",
      "not-an-ip",
      "10.0.0.1",
      "127.0.0.2",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.1.1",
      "100.64.0.1",
      "100.127.255.254",
      "0.0.0.0",
      "198.51.100.23",
      "203.0.113.10",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "FD12:3456::1",
      "fe80::1",
      "FE80::1",
      "ff02::1",
      "2001:db8::1",
      "::ffff:10.0.0.1",
      "::ffff:192.168.1.1",
      "1:2:3",
      "::::",
    ];
    for (let i = 0; i < blocked.length; i++) {
      assertEquals(
        await getLocationFromIP(blocked[i], `non-public-${i}`),
        null,
        `expected ${blocked[i]} to be skipped`,
      );
    }
    assertEquals(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("registration location: single-name city-state is not repeated", async () => {
  const singapore = await resolveRegistrationLocation({
    signup_client: { platform: "app" },
    signup_location: {
      latitude: 1.3521,
      longitude: 103.8198,
      city: "Singapore",
      country: "Singapore",
      country_code: "SG",
      source: "device_gps",
    },
  });
  assertEquals(singapore?.label, "Singapore");
  assertEquals(singapore?.city, "Singapore");
  assertEquals(singapore?.country, "Singapore");
  assertEquals(singapore?.countryCode, "SG");
});

Deno.test("registration location: a failed web lookup runs once and degrades to unknown", async () => {
  let calls = 0;
  const unknown = await resolveRegistrationLocation(
    { signup_client: { platform: "web", ip: "8.8.8.8" } },
    {
      lookup: () => {
        calls += 1;
        return Promise.reject(new Error("geolocation provider unavailable"));
      },
    },
  );
  assertEquals(unknown, null);
  assertEquals(calls, 1);

  calls = 0;
  const stored = await resolveRegistrationLocation(
    {
      signup_client: { platform: "web", ip: "8.8.8.8" },
      signup_location: { city: "Berlin", country: "Germany" },
    },
    {
      lookup: () => {
        calls += 1;
        return Promise.resolve(null);
      },
    },
  );
  assertEquals(stored, {
    label: "Berlin, Germany",
    kind: "region",
    source: "signup_metadata",
    city: "Berlin",
    region: null,
    country: "Germany",
    countryCode: null,
    coordinates: null,
    sourceDetail: null,
    precision: "approximate",
    accuracyMeters: null,
  });
  assertEquals(calls, 1);
});

Deno.test("registration location: a hung lookup is bounded", async () => {
  const started = Date.now();
  const location = await resolveRegistrationLocation(
    { signup_client: { platform: "app", ip: "8.8.8.8" } },
    {
      lookup: () => new Promise(() => {}),
      timeoutMs: 10,
    },
  );
  assertEquals(location, null);
  assert(Date.now() - started < 1000);
});

Deno.test("new user message: includes name, device details and approximate location", () => {
  const message = renderNewUserTelegramMessage({
    id: "user-1",
    email: "ada@example.com",
    first_name: "Ada",
    second_name: "Lovelace",
  }, {
    fullName: "Ada Lovelace",
    device: {
      label: "iOS · Safari",
      client: "Safari",
      os: "iOS",
      deviceType: "Mobile",
      userAgent: IPHONE_UA,
    },
    location: {
      label: "Berlin, Germany",
      kind: "region",
      source: "ip_lookup",
      city: "Berlin",
      region: null,
      country: "Germany",
      countryCode: "DE",
      coordinates: { latitude: 52.52, longitude: 13.41 },
      sourceDetail: null,
      precision: "approximate",
      accuracyMeters: null,
    },
  });

  assertStringIncludes(message, "Name:</b> Ada Lovelace");
  assertStringIncludes(message, "Device:</b> iOS · Safari");
  assertStringIncludes(message, "OS:</b> iOS");
  assertStringIncludes(message, "Client:</b> Safari");
  assertStringIncludes(message, "Device type:</b> Mobile");
  assertStringIncludes(message, `User-Agent:</b> <code>${IPHONE_UA}</code>`);
  assertStringIncludes(message, "Location:</b> Berlin, Germany (approx. from IP)");
  assertStringIncludes(message, "City:</b> Berlin");
  assertStringIncludes(message, "Region:</b> unavailable");
  assertStringIncludes(message, "Country:</b> Germany (DE)");
  assertStringIncludes(message, "Coordinates:</b> 52.52, 13.41 (approx.)");
  assertStringIncludes(message, "Location source:</b> IP lookup");
  assertStringIncludes(message, "Location accuracy:</b> unavailable");
});

Deno.test("new user message: device location shows close coordinates and accuracy", () => {
  const message = renderNewUserTelegramMessage({
    id: "user-device",
    email: "ada@example.com",
    first_name: "Ada",
  }, {
    fullName: "Ada",
    device: {
      label: "Pixel 8 · FoodShare 2.3.0",
      client: "FoodShare 2.3.0",
      os: "Android",
      deviceType: "Mobile",
      userAgent: "okhttp/4.12.0",
    },
    location: {
      label: "Berlin, Germany",
      kind: "region",
      source: "signup_metadata",
      city: "Berlin",
      region: null,
      country: "Germany",
      countryCode: "DE",
      coordinates: { latitude: 52.5200, longitude: 13.4050 },
      sourceDetail: "device_gps",
      precision: "device",
      accuracyMeters: 15,
    },
  });
  assertStringIncludes(message, "Device:</b> Pixel 8 · FoodShare 2.3.0");
  assertStringIncludes(message, "Location:</b> Berlin, Germany (device location)");
  assertStringIncludes(message, "Coordinates:</b> 52.5200, 13.4050 (device)");
  assertStringIncludes(message, "Location source:</b> signup metadata (device_gps)");
  assertStringIncludes(message, "Location accuracy:</b> ±15 m");
});

Deno.test("new user message: gateway capture covers a signup with no client metadata", async () => {
  const record = {
    id: "user-gateway",
    email: "native@example.com",
    first_name: "Native",
    created_time: "2026-12-13T18:00:00Z",
  };
  // The Kong pre-function fills this from the request when the app sends no
  // data. The source marks it as inferred rather than client supplied.
  const metadata = {
    signup_client: {
      platform: "app",
      source: "gateway",
      user_agent: "FoodShare/9.9.9 (iPhone; iOS 17.5; Scale/3.00)",
      ip: "8.8.8.8",
    },
  };
  const device = resolveRegistrationDevice(record, metadata);
  assertEquals(device, {
    label: "iPhone · FoodShare 9.9.9",
    inferred: true,
    client: "FoodShare 9.9.9",
    os: "iOS",
    deviceType: "Mobile",
    userAgent: "FoodShare/9.9.9 (iPhone; iOS 17.5; Scale/3.00)",
  });
  const location = await resolveRegistrationLocation(metadata, {
    lookup: () =>
      Promise.resolve({
        latitude: 37.386,
        longitude: -122.0838,
        city: "Mountain View",
        region: "California",
        country: "United States",
        countryCode: "US",
      }),
  });

  const message = renderNewUserTelegramMessage(record, {
    fullName: resolveRegistrationName(record, metadata),
    device,
    location,
  });

  assertStringIncludes(message, "New Registration on FoodShare");
  assertStringIncludes(message, "Name:</b> Native");
  assertStringIncludes(message, "Email:</b> <code>native@example.com</code>");
  assertStringIncludes(message, "Source:</b>");
  assertStringIncludes(message, "Web / App");
  assertStringIncludes(message, "Joined:</b> 2026-12-13T18:00:00Z");
  assertStringIncludes(
    message,
    "Device:</b> iPhone · FoodShare 9.9.9 (inferred from signup request)",
  );
  assertStringIncludes(message, "OS:</b> iOS");
  assertStringIncludes(message, "Client:</b> FoodShare 9.9.9");
  assertStringIncludes(message, "Device type:</b> Mobile");
  assertStringIncludes(
    message,
    "User-Agent:</b> <code>FoodShare/9.9.9 (iPhone; iOS 17.5; Scale/3.00)</code>",
  );
  assertStringIncludes(
    message,
    "Location:</b> Mountain View, California, United States (approx. from IP)",
  );
  assertStringIncludes(message, "City:</b> Mountain View");
  assertStringIncludes(message, "Region:</b> California");
  assertStringIncludes(message, "Country:</b> United States (US)");
  assertStringIncludes(message, "Coordinates:</b> 37.39, -122.08 (approx.)");
  assertStringIncludes(message, "Location source:</b> IP lookup");
  assertStringIncludes(message, "Location accuracy:</b> unavailable");
  assert(!message.includes("8.8.8.8"));
});

Deno.test("new user message: no metadata still names the fallback device and location", () => {
  const message = renderNewUserTelegramMessage({
    id: "user-none",
    email: "none@example.com",
    first_name: "No",
    created_time: "2026-12-13T18:00:00Z",
  });

  assertStringIncludes(message, "Name:</b> No");
  assertStringIncludes(message, "Email:</b> <code>none@example.com</code>");
  assertStringIncludes(message, "Source:</b>");
  assertStringIncludes(message, "Web / App");
  assertStringIncludes(message, "Joined:</b> 2026-12-13T18:00:00Z");
  assertStringIncludes(message, "Device:</b> Unknown device (not reported)");
  assertStringIncludes(message, "OS:</b> unavailable");
  assertStringIncludes(message, "Client:</b> unavailable");
  assertStringIncludes(message, "Device type:</b> Unknown");
  assertStringIncludes(message, "User-Agent:</b> unavailable");
  assertStringIncludes(
    message,
    "Location:</b> approximate location unavailable",
  );
  assertStringIncludes(message, "City:</b> unavailable");
  assertStringIncludes(message, "Region:</b> unavailable");
  assertStringIncludes(message, "Country:</b> unavailable");
  assertStringIncludes(message, "Coordinates:</b> unavailable");
  assertStringIncludes(message, "Location source:</b> unavailable");
});

Deno.test("new user message: stored region without coordinates marks coordinates unavailable", () => {
  const message = renderNewUserTelegramMessage({
    id: "user-1",
    email: "ada@example.com",
  }, {
    fullName: "Ada",
    device: {
      label: "macOS · Chrome",
      client: "Chrome",
      os: "macOS",
      deviceType: "Desktop",
      userAgent: MAC_UA,
    },
    location: {
      label: "Berlin, Germany",
      kind: "region",
      source: "signup_metadata",
      city: "Berlin",
      region: null,
      country: "Germany",
      countryCode: "DE",
      coordinates: null,
      sourceDetail: "ip_geolocation",
      precision: "approximate",
      accuracyMeters: null,
    },
  });
  assertStringIncludes(
    message,
    "Location source:</b> signup metadata (ip_geolocation)",
  );
  assertStringIncludes(message, "Region:</b> unavailable");
  assertStringIncludes(message, "Coordinates:</b> unavailable");
});

Deno.test("new user message: reports missing enrichment and escapes values", () => {
  const missing = renderNewUserTelegramMessage({
    id: "user-1",
    email: "ada@example.com",
    first_name: "Ada",
  });
  assertStringIncludes(missing, "Device:</b> Unknown device (not reported)");
  assertStringIncludes(missing, "OS:</b> unavailable");
  assertStringIncludes(missing, "Client:</b> unavailable");
  assertStringIncludes(missing, "Device type:</b> Unknown");
  assertStringIncludes(missing, "User-Agent:</b> unavailable");
  assertStringIncludes(
    missing,
    "Location:</b> approximate location unavailable",
  );
  assertStringIncludes(missing, "City:</b> unavailable");
  assertStringIncludes(missing, "Region:</b> unavailable");
  assertStringIncludes(missing, "Country:</b> unavailable");
  assertStringIncludes(missing, "Coordinates:</b> unavailable");
  assertStringIncludes(missing, "Location source:</b> unavailable");

  const inferred = renderNewUserTelegramMessage({
    id: "user-1",
    email: "ada@example.com",
  }, {
    fullName: "Ada",
    device: {
      label: "iPhone · FoodShare 9.9.9",
      inferred: true,
      client: "FoodShare 9.9.9",
      os: "iOS",
      deviceType: "Mobile",
      userAgent: "FoodShare/9.9.9 (iPhone; iOS 17.5; Scale/3.00)",
    },
    location: null,
  });
  assertStringIncludes(
    inferred,
    "Device:</b> iPhone · FoodShare 9.9.9 (inferred from signup request)",
  );
  assertStringIncludes(
    inferred,
    "User-Agent:</b> <code>FoodShare/9.9.9 (iPhone; iOS 17.5; Scale/3.00)</code>",
  );
  assertStringIncludes(
    inferred,
    "Location:</b> approximate location unavailable",
  );
  assertStringIncludes(inferred, "Location source:</b> unavailable");

  const escaped = renderNewUserTelegramMessage({ id: "user-1" }, {
    fullName: "<b>Ada</b>",
    device: {
      label: "<script>",
      client: "<img src=x>",
      os: "<i>iOS</i>",
      deviceType: "Mobile",
      userAgent: "<b>ua</b>",
    },
    location: {
      label: "<i>Berlin</i>",
      kind: "region",
      source: "signup_metadata",
      city: "<b>Berlin</b>",
      region: "<u>State</u>",
      country: "<em>Germany</em>",
      countryCode: "DE",
      coordinates: null,
      sourceDetail: "<b>source</b>",
      precision: "approximate",
      accuracyMeters: null,
    },
  });
  assertStringIncludes(escaped, "&lt;b&gt;Ada&lt;/b&gt;");
  assertStringIncludes(escaped, "&lt;script&gt;");
  assertStringIncludes(escaped, "&lt;img src=x&gt;");
  assertStringIncludes(escaped, "&lt;i&gt;iOS&lt;/i&gt;");
  assertStringIncludes(escaped, "&lt;b&gt;ua&lt;/b&gt;");
  assertStringIncludes(escaped, "&lt;i&gt;Berlin&lt;/i&gt;");
  assertStringIncludes(escaped, "City:</b> &lt;b&gt;Berlin&lt;/b&gt;");
  assertStringIncludes(escaped, "Region:</b> &lt;u&gt;State&lt;/u&gt;");
  assertStringIncludes(
    escaped,
    "Country:</b> &lt;em&gt;Germany&lt;/em&gt; (DE)",
  );
  assertStringIncludes(escaped, "Coordinates:</b> unavailable");
  assertStringIncludes(
    escaped,
    "Location source:</b> signup metadata (&lt;b&gt;source&lt;/b&gt;)",
  );

  const sourceEscaped = renderNewUserTelegramMessage({
    id: "user-1",
    telegram_id: 987654321,
    username: "<b>bad</b>",
  });
  assertStringIncludes(sourceEscaped, "@&lt;b&gt;bad&lt;/b&gt;");
});

Deno.test("new user message: caps hostile field lengths below Telegram's limit", () => {
  const long = "x".repeat(5000);
  const message = renderNewUserTelegramMessage({
    id: "user-1",
    email: `${long}@example.com`,
    first_name: long,
    second_name: long,
    nickname: long,
    telegram_id: 987654321,
    created_time: long,
  }, {
    fullName: long,
    device: {
      label: long,
      client: long,
      os: long,
      deviceType: "Mobile",
      userAgent: long,
    },
    location: {
      label: long,
      kind: "region",
      source: "signup_metadata",
      city: long,
      region: long,
      country: long,
      countryCode: long,
      coordinates: { latitude: 1, longitude: 2 },
      sourceDetail: long,
      precision: "approximate",
      accuracyMeters: null,
    },
  });

  assert(
    message.length <= 4096,
    `message length ${message.length} exceeds Telegram's limit`,
  );
  assertStringIncludes(message, "Manage in Admin Dashboard");
});

Deno.test("registration metadata: reads auth user metadata and degrades safely", async () => {
  const withMetadata = (userMetadata: Record<string, unknown> | null) =>
    ({
      supabase: {
        auth: {
          admin: {
            getUserById: () =>
              Promise.resolve({
                data: {
                  user: userMetadata ? { user_metadata: userMetadata } : null,
                },
                error: null,
              }),
          },
        },
      },
    }) as unknown as NotificationContext;

  assertEquals(
    await fetchRegistrationMetadata(withMetadata({ name: "Ada" }), "user-1"),
    { name: "Ada" },
  );
  assertEquals(await fetchRegistrationMetadata(withMetadata(null), "user-1"), {});
  assertEquals(await fetchRegistrationMetadata(mockContext, "user-1"), {});
  assertEquals(await fetchRegistrationMetadata(withMetadata({ name: "Ada" }), undefined), {});
});

Deno.test("registration scrub: clears raw request fields and signup location only when present", async () => {
  const updates: Record<string, unknown>[] = [];
  const context = {
    supabase: {
      auth: {
        admin: {
          updateUserById: (
            _id: string,
            attributes: { user_metadata?: Record<string, unknown> },
          ) => {
            updates.push(attributes.user_metadata ?? {});
            return Promise.resolve({ data: { user: {} }, error: null });
          },
        },
      },
    },
  } as unknown as NotificationContext;

  await scrubRegistrationSecrets(context, "user-1", { name: "Ada" });
  assertEquals(updates, []);
  await scrubRegistrationSecrets(context, "user-1", {
    signup_location: { latitude: 52.52, longitude: 13.405 },
  });
  await scrubRegistrationSecrets(context, "user-1", {
    signup_client: {
      platform: "ios",
      ip: "8.8.8.8",
      user_agent: "FoodShare/9.9.9",
      gateway_ip: "8.8.8.8",
    },
    signup_location: { latitude: 52.52, longitude: 13.405 },
  });
  assertEquals(updates, [
    { signup_location: null },
    {
      signup_client: { platform: "ios", gateway_ip: "8.8.8.8" },
      signup_location: null,
    },
  ]);
  await scrubRegistrationSecrets(context, undefined, {
    signup_client: { ip: "8.8.8.8" },
  });
  assertEquals(updates.length, 2);
});

Deno.test("handleTriggerNewUser: enriches the Telegram message from auth metadata", async () => {
  const previousChat = Deno.env.get("ADMIN_CHAT_ID");
  const previousToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const originalFetch = globalThis.fetch;
  let sentText = "";

  Deno.env.set("ADMIN_CHAT_ID", "-1001234567890");
  Deno.env.set("TELEGRAM_BOT_TOKEN", "123456789:ABCdefGHIjklMNOpqrsTUVwxyz");
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("api.telegram.org")) {
      sentText = JSON.parse(String(init?.body)).text;
      return Promise.resolve(
        new Response(
          JSON.stringify({ ok: true, result: { message_id: 1 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return originalFetch(input, init);
  };

  let scrubbedMetadata: Record<string, unknown> | null = null;
  let deliveryProof = true;

  try {
    const context = {
      requestId: "test-request-id",
      supabase: {
        auth: {
          admin: {
            getUserById: () =>
              Promise.resolve({
                data: {
                  user: {
                    user_metadata: {
                      delivery_proof: deliveryProof,
                      signup_client: {
                        platform: "ios",
                        user_agent: IPHONE_UA,
                        ip: "8.8.8.8",
                      },
                      signup_location: {
                        latitude: 52.52,
                        longitude: 13.405,
                        city: "Berlin",
                        country: "Germany",
                        source: "ip_geolocation",
                      },
                    },
                  },
                },
                error: null,
              }),
            deleteUser: (_id: string) => Promise.resolve({ error: null }),
            updateUserById: (
              _id: string,
              attributes: { user_metadata?: Record<string, unknown> },
            ) => {
              scrubbedMetadata = attributes.user_metadata ?? null;
              return Promise.resolve({ data: { user: {} }, error: null });
            },
          },
        },
      },
    } as unknown as NotificationContext;

    const result = await handleTriggerNewUser({
      record: {
        id: "user-1",
        first_name: "Ada",
        second_name: "Lovelace",
        email: "success+signup-native-capture-20261217024902@simulator.amazonses.com",
      },
    }, context);

    assertEquals(result.success, true);
    // delivery_proof signups are the deploy probe: the admin notification is
    // suppressed (no Telegram noise), but the rendered message is still captured
    // in the delivery proof so the probe can verify the path.
    assertEquals(sentText, "");
    assertEquals(result.enrichment?.profileId, "user-1");
    assertEquals(result.enrichment?.deviceInferred, false);
    assertEquals(result.enrichment?.locationAvailable, true);
    const proof = result.enrichment?.text ?? "";
    assertStringIncludes(proof, "Name:</b> Ada Lovelace");
    assertStringIncludes(
      proof,
      "Email:</b> <code>success+signup-native-capture-20261217024902@simulator.amazonses.com</code>",
    );
    assertStringIncludes(proof, "Device:</b> iPhone · Safari");
    assertStringIncludes(proof, "OS:</b> iOS");
    assertStringIncludes(proof, "Client:</b> Safari");
    assertStringIncludes(proof, "Device type:</b> Mobile");
    assertStringIncludes(proof, `User-Agent:</b> <code>${IPHONE_UA}</code>`);
    assertStringIncludes(proof, "Location:</b> Berlin, Germany (approx.)");
    assertStringIncludes(proof, "City:</b> Berlin");
    assertStringIncludes(proof, "Region:</b> unavailable");
    assertStringIncludes(proof, "Country:</b> Germany");
    assertStringIncludes(proof, "Coordinates:</b> 52.52, 13.40 (approx.)");
    assertStringIncludes(
      proof,
      "Location source:</b> signup metadata (ip_geolocation)",
    );
    assertStringIncludes(proof, "Location accuracy:</b> unavailable");
    assertStringIncludes(proof, "Joined:</b>");
    // The raw UA is in the delivery proof per requirement; the raw IP stays out.
    assert(proof.includes(IPHONE_UA));
    assert(!proof.includes("8.8.8.8"));

    const scrubbed = scrubbedMetadata as unknown as
      | Record<string, unknown>
      | null;
    // GoTrue merges user_metadata at the top level and deletes keys set to
    // null; only the scrubbed signup_client and the cleared signup_location
    // are sent, so every other key stays as it is.
    assertEquals(Object.keys(scrubbed ?? {}).sort(), [
      "signup_client",
      "signup_location",
    ]);
    assertEquals(scrubbed?.signup_location, null);
    const scrubbedClient = scrubbed?.signup_client as
      | Record<string, unknown>
      | undefined;
    assertEquals(scrubbedClient?.user_agent, undefined);
    assertEquals(scrubbedClient?.ip, undefined);

    deliveryProof = false;
    const unmarked = await handleTriggerNewUser({
      record: {
        id: "user-2",
        email: "success+signup-capture-20261218062815@simulator.amazonses.com",
      },
    }, context);
    assertEquals(unmarked.success, true);
    assertEquals(unmarked.message, "Probe signup — admin notification suppressed");
    assertEquals(unmarked.enrichment, undefined);
    assertEquals(sentText, "");
  } finally {
    globalThis.fetch = originalFetch;
    if (previousChat === undefined) Deno.env.delete("ADMIN_CHAT_ID");
    else Deno.env.set("ADMIN_CHAT_ID", previousChat);
    if (previousToken === undefined) Deno.env.delete("TELEGRAM_BOT_TOKEN");
    else Deno.env.set("TELEGRAM_BOT_TOKEN", previousToken);
  }
});

Deno.test("handleTriggerNewUser: a normal signup does not copy the message", async () => {
  const previousChat = Deno.env.get("ADMIN_CHAT_ID");
  const previousToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const originalFetch = globalThis.fetch;

  Deno.env.set("ADMIN_CHAT_ID", "-1001234567890");
  Deno.env.set("TELEGRAM_BOT_TOKEN", "123456789:ABCdefGHIjklMNOpqrsTUVwxyz");
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("api.telegram.org")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ ok: true, result: { message_id: 1 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.includes("ipwho.is")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            success: true,
            latitude: 37.386,
            longitude: -122.0838,
            city: "Mountain View",
            region: "California",
            country: "United States",
            country_code: "US",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return originalFetch(input, init);
  };

  try {
    const context = {
      requestId: "test-request-id",
      supabase: {
        auth: {
          admin: {
            getUserById: () =>
              Promise.resolve({
                data: {
                  user: {
                    user_metadata: {
                      signup_client: {
                        platform: "ios",
                        user_agent: IPHONE_UA,
                        ip: "8.8.8.8",
                      },
                    },
                  },
                },
                error: null,
              }),
            updateUserById: () => Promise.resolve({ data: { user: {} }, error: null }),
          },
        },
      },
    } as unknown as NotificationContext;

    const result = await handleTriggerNewUser({
      record: {
        id: "user-normal",
        first_name: "Ada",
        second_name: "Lovelace",
        email: "ada@example.com",
      },
    }, context);

    assertEquals(result.success, true);
    assertEquals(result.enrichment?.profileId, "user-normal");
    assertEquals(result.enrichment?.text, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousChat === undefined) Deno.env.delete("ADMIN_CHAT_ID");
    else Deno.env.set("ADMIN_CHAT_ID", previousChat);
    if (previousToken === undefined) Deno.env.delete("TELEGRAM_BOT_TOKEN");
    else Deno.env.set("TELEGRAM_BOT_TOKEN", previousToken);
  }
});

interface GeoStubResponse {
  status?: number;
  payload: unknown;
}

type GeoStub = GeoStubResponse | ((ip: string, url: string) => GeoStubResponse);

interface RegistrationDeliveryHarness {
  sentTexts: string[];
  requestedUrls: string[];
  geoIps: string[];
  scrubbedMetadata: Record<string, unknown>[];
  rpcCalls: { fn: string; params: Record<string, unknown> }[];
  deliver(
    record: Record<string, unknown>,
  ): Promise<Awaited<ReturnType<typeof handleTrigger>>>;
}

interface RegistrationHarnessOptions {
  appMetadata?: Record<string, unknown>;
  rpc?: (
    fn: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
}

async function withRegistrationDeliveryHarness(
  metadata: Record<string, unknown>,
  geoResponse: GeoStub,
  run: (harness: RegistrationDeliveryHarness) => Promise<void>,
  options: RegistrationHarnessOptions = {},
): Promise<void> {
  const previousChat = Deno.env.get("ADMIN_CHAT_ID");
  const previousToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const originalFetch = globalThis.fetch;
  const previousBreaker = {
    state: ipApiCircuitBreaker.state,
    failures: ipApiCircuitBreaker.failures,
    lastFailure: ipApiCircuitBreaker.lastFailure,
  };
  Deno.env.set("ADMIN_CHAT_ID", "-1001234567890");
  Deno.env.set("TELEGRAM_BOT_TOKEN", "123456789:ABCdefGHIjklMNOpqrsTUVwxyz");
  ipApiCircuitBreaker.state = "closed";
  ipApiCircuitBreaker.failures = 0;
  ipApiCircuitBreaker.lastFailure = 0;

  const sentTexts: string[] = [];
  const requestedUrls: string[] = [];
  const geoIps: string[] = [];
  const scrubbedMetadata: Record<string, unknown>[] = [];
  const rpcCalls: { fn: string; params: Record<string, unknown> }[] = [];

  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requestedUrls.push(url);
    if (url.includes("api.telegram.org")) {
      const payload = JSON.parse(String(init?.body ?? "{}"));
      sentTexts.push(payload.text);
      return Promise.resolve(
        new Response(
          JSON.stringify({ ok: true, result: { message_id: 1 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.includes("ipwho.is") || url.includes("ipapi.co")) {
      const parsedUrl = new URL(url);
      const ip = parsedUrl.hostname === "ipwho.is"
        ? decodeURIComponent(parsedUrl.pathname.slice(1))
        : decodeURIComponent(parsedUrl.pathname.split("/").filter(Boolean)[0] ?? "");
      geoIps.push(ip);
      const stub = typeof geoResponse === "function" ? geoResponse(ip, url) : geoResponse;
      return Promise.resolve(
        new Response(JSON.stringify(stub.payload), {
          status: stub.status ?? 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return Promise.reject(new Error(`Unexpected network request: ${url}`));
  };

  const supabase: Record<string, unknown> = {
    auth: {
      admin: {
        getUserById: () =>
          Promise.resolve({
            data: {
              user: {
                user_metadata: metadata,
                app_metadata: options.appMetadata ?? {},
              },
            },
            error: null,
          }),
        updateUserById: (
          _id: string,
          attributes: { user_metadata?: Record<string, unknown> },
        ) => {
          scrubbedMetadata.push(attributes.user_metadata ?? {});
          return Promise.resolve({ data: { user: {} }, error: null });
        },
      },
    },
  };
  if (options.rpc) {
    supabase.rpc = async (
      fn: string,
      params: Record<string, unknown>,
    ) => {
      rpcCalls.push({ fn, params });
      return await options.rpc!(fn, params);
    };
  }
  const context = {
    requestId: "test-request-id",
    supabase,
  } as unknown as NotificationContext;

  try {
    await run({
      sentTexts,
      requestedUrls,
      geoIps,
      scrubbedMetadata,
      rpcCalls,
      deliver: (record) => handleTrigger("new-user", { record }, context),
    });
  } finally {
    globalThis.fetch = originalFetch;
    ipApiCircuitBreaker.state = previousBreaker.state;
    ipApiCircuitBreaker.failures = previousBreaker.failures;
    ipApiCircuitBreaker.lastFailure = previousBreaker.lastFailure;
    if (previousChat === undefined) Deno.env.delete("ADMIN_CHAT_ID");
    else Deno.env.set("ADMIN_CHAT_ID", previousChat);
    if (previousToken === undefined) Deno.env.delete("TELEGRAM_BOT_TOKEN");
    else Deno.env.set("TELEGRAM_BOT_TOKEN", previousToken);
  }
}

interface ExpectedNotificationFields {
  name: string;
  device: string;
  os: string;
  client: string;
  deviceType: string;
  userAgent?: string;
  location: string;
  city: string;
  region: string;
  country: string;
  coordinates: string;
  source: string;
}

function assertDeliveredNotification(
  message: string,
  expected: ExpectedNotificationFields,
): void {
  assertStringIncludes(message, `Name:</b> ${expected.name}`);
  assertStringIncludes(message, `Device:</b> ${expected.device}`);
  assertStringIncludes(message, `OS:</b> ${expected.os}`);
  assertStringIncludes(message, `Client:</b> ${expected.client}`);
  assertStringIncludes(message, `Device type:</b> ${expected.deviceType}`);
  if (expected.userAgent) {
    assertStringIncludes(message, `User-Agent:</b> <code>${expected.userAgent}</code>`);
  }
  assertStringIncludes(message, `Location:</b> ${expected.location}`);
  assertStringIncludes(message, `City:</b> ${expected.city}`);
  assertStringIncludes(message, `Region:</b> ${expected.region}`);
  assertStringIncludes(message, `Country:</b> ${expected.country}`);
  assertStringIncludes(message, `Coordinates:</b> ${expected.coordinates}`);
  assertStringIncludes(message, `Location source:</b> ${expected.source}`);
}

const UNAVAILABLE_LOCATION = {
  location: "approximate location unavailable",
  city: "unavailable",
  region: "unavailable",
  country: "unavailable",
  coordinates: "unavailable",
  source: "unavailable",
} as const;

Deno.test("handleTriggerNewUser: delivers mobile device and IP location from a public signup", async () => {
  await withRegistrationDeliveryHarness(
    {
      signup_client: {
        platform: "web",
        user_agent: ANDROID_UA,
        ip: "8.8.8.8",
      },
    },
    {
      payload: {
        success: true,
        latitude: 37.386,
        longitude: -122.0838,
        city: "Mountain View",
        region: "California",
        country: "United States",
        country_code: "US",
      },
    },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-mobile",
        first_name: "Maya",
        second_name: "Chen",
        email: "maya@example.com",
        email_verified: false,
        created_time: "2026-12-16T08:00:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(result.enrichment?.device, "Pixel 8 · Chrome");
      assertEquals(
        result.enrichment?.location,
        "Mountain View, California, United States",
      );
      assertEquals(result.enrichment?.locationAvailable, true);
      assertEquals(harness.sentTexts.length, 1);
      const message = harness.sentTexts[0];
      assertDeliveredNotification(message, {
        name: "Maya Chen",
        device: "Pixel 8 · Chrome",
        os: "Android",
        client: "Chrome",
        deviceType: "Mobile",
        userAgent: ANDROID_UA,
        location: "Mountain View, California, United States (approx. from IP)",
        city: "Mountain View",
        region: "California",
        country: "United States (US)",
        coordinates: "37.39, -122.08 (approx.)",
        source: "IP lookup",
      });
      assertStringIncludes(message, "Email:</b> <code>maya@example.com</code>");
      assert(!message.includes("8.8.8.8"));
      assertEquals(harness.geoIps, ["8.8.8.8"]);
      assertEquals(harness.scrubbedMetadata, [
        { signup_client: { platform: "web" } },
      ]);
    },
  );
});

Deno.test("handleTriggerNewUser: delivers desktop device and IP location from a public signup", async () => {
  await withRegistrationDeliveryHarness(
    {
      signup_client: {
        platform: "web",
        user_agent: WINDOWS_CHROME_UA,
        ip: "1.1.1.1",
      },
    },
    {
      payload: {
        success: true,
        latitude: -33.8688,
        longitude: 151.2093,
        city: "Sydney",
        region: "New South Wales",
        country: "Australia",
        country_code: "AU",
      },
    },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-desktop",
        first_name: "Leo",
        second_name: "Park",
        email: "leo@example.com",
        email_verified: true,
        created_time: "2026-12-16T08:05:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(result.enrichment?.device, "Windows · Chrome");
      assertEquals(
        result.enrichment?.location,
        "Sydney, New South Wales, Australia",
      );
      assertEquals(harness.sentTexts.length, 1);
      const message = harness.sentTexts[0];
      assertDeliveredNotification(message, {
        name: "Leo Park",
        device: "Windows · Chrome",
        os: "Windows",
        client: "Chrome",
        deviceType: "Desktop",
        userAgent: WINDOWS_CHROME_UA,
        location: "Sydney, New South Wales, Australia (approx. from IP)",
        city: "Sydney",
        region: "New South Wales",
        country: "Australia (AU)",
        coordinates: "-33.87, 151.21 (approx.)",
        source: "IP lookup",
      });
      assert(!message.includes("1.1.1.1"));
      assertEquals(harness.geoIps, ["1.1.1.1"]);
      assertEquals(harness.scrubbedMetadata, [
        { signup_client: { platform: "web" } },
      ]);
    },
  );
});

Deno.test("handleTriggerNewUser: derives location from the forwarded client IP header", async () => {
  const signupRequest = new Request(
    "https://api.foodshare.club/auth/v1/signup",
    {
      headers: {
        "user-agent": IPHONE_UA,
        "x-forwarded-for": "8.8.8.8, 8.8.4.4",
        "x-real-ip": "",
      },
    },
  );
  const forwardedIp = getClientIp(signupRequest) ?? "";
  assertEquals(forwardedIp, "8.8.4.4");

  await withRegistrationDeliveryHarness(
    {
      signup_client: {
        platform: "web",
        user_agent: signupRequest.headers.get("user-agent"),
        ip: forwardedIp,
        gateway_ip: "10.0.0.9",
      },
    },
    {
      payload: {
        success: true,
        latitude: 43.6532,
        longitude: -79.3832,
        city: "Toronto",
        region: "Ontario",
        country: "Canada",
        country_code: "CA",
      },
    },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-forwarded",
        first_name: "Nora",
        second_name: "Silva",
        email: "nora@example.com",
        email_verified: false,
        created_time: "2026-12-16T08:10:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(harness.sentTexts.length, 1);
      const message = harness.sentTexts[0];
      assertDeliveredNotification(message, {
        name: "Nora Silva",
        device: "iPhone · Safari",
        os: "iOS",
        client: "Safari",
        deviceType: "Mobile",
        userAgent: IPHONE_UA,
        location: "Toronto, Ontario, Canada (approx. from IP)",
        city: "Toronto",
        region: "Ontario",
        country: "Canada (CA)",
        coordinates: "43.65, -79.38 (approx.)",
        source: "IP lookup",
      });
      assert(!message.includes("8.8.4.4"));
      assert(!message.includes("8.8.8.8"));
      assertEquals(harness.geoIps, ["8.8.4.4"]);
      assertEquals(harness.requestedUrls.filter((url) => url.includes("ipwho.is")), [
        "https://ipwho.is/8.8.4.4",
      ]);
      assertEquals(harness.scrubbedMetadata, [
        { signup_client: { platform: "web", gateway_ip: "10.0.0.9" } },
      ]);
    },
  );
});

Deno.test("handleTriggerNewUser: malformed forwarded web IP falls back to the gateway IP", async () => {
  await withRegistrationDeliveryHarness(
    {
      signup_client: {
        platform: "web",
        user_agent: IPHONE_UA,
        ip: "1:2:3",
        gateway_ip: "8.8.8.8",
      },
    },
    {
      payload: {
        success: true,
        latitude: 37.386,
        longitude: -122.0838,
        city: "Mountain View",
        region: "California",
        country: "United States",
        country_code: "US",
      },
    },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-malformed-forwarded",
        first_name: "Mika",
        email: "mika@example.com",
        email_verified: false,
        created_time: "2026-12-16T08:28:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(harness.geoIps, ["8.8.8.8"]);
      assertDeliveredNotification(harness.sentTexts[0], {
        name: "Mika",
        device: "iPhone · Safari",
        os: "iOS",
        client: "Safari",
        deviceType: "Mobile",
        userAgent: IPHONE_UA,
        location: "Mountain View, California, United States (approx. from IP)",
        city: "Mountain View",
        region: "California",
        country: "United States (US)",
        coordinates: "37.39, -122.08 (approx.)",
        source: "IP lookup",
      });
      assert(!harness.sentTexts[0].includes("1:2:3"));
      assert(!harness.sentTexts[0].includes("8.8.8.8"));
      assertEquals(harness.scrubbedMetadata, [
        { signup_client: { platform: "web", gateway_ip: "8.8.8.8" } },
      ]);
    },
  );
});

Deno.test("handleTriggerNewUser: failed location lookup still delivers the notification with safe fallback", async () => {
  await withRegistrationDeliveryHarness(
    {
      signup_client: {
        platform: "web",
        user_agent: MAC_UA,
        ip: "1.0.0.1",
      },
    },
    { status: 503, payload: { success: false } },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-failed-geo",
        first_name: "Lina",
        email: "lina@example.com",
        email_verified: false,
        created_time: "2026-12-16T08:15:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(result.enrichment?.locationAvailable, false);
      assertEquals(result.enrichment?.location, null);
      assertEquals(harness.sentTexts.length, 1);
      const message = harness.sentTexts[0];
      assertDeliveredNotification(message, {
        name: "Lina",
        device: "macOS · Safari",
        os: "macOS",
        client: "Safari",
        deviceType: "Desktop",
        ...UNAVAILABLE_LOCATION,
      });
      assertStringIncludes(message, "Location accuracy:</b> unavailable");
      assert(!message.includes("1.0.0.1"));
      assertEquals(harness.geoIps, ["1.0.0.1", "1.0.0.1"]);
      const geoUrls = harness.requestedUrls.filter((url) =>
        url.includes("ipwho.is") || url.includes("ipapi.co")
      );
      assertEquals(geoUrls, [
        "https://ipwho.is/1.0.0.1",
        "https://ipapi.co/1.0.0.1/json/",
      ]);
      assertEquals(harness.scrubbedMetadata, [
        { signup_client: { platform: "web" } },
      ]);
    },
  );
});

Deno.test("handleTriggerNewUser: missing client IP skips lookup and still delivers device details", async () => {
  await withRegistrationDeliveryHarness(
    {
      signup_client: {
        platform: "web",
        user_agent: IPHONE_UA,
      },
    },
    { status: 503, payload: { success: false } },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-no-ip",
        first_name: "Omar",
        email: "omar@example.com",
        email_verified: false,
        created_time: "2026-12-16T08:20:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(result.enrichment?.locationAvailable, false);
      assertEquals(harness.sentTexts.length, 1);
      assertDeliveredNotification(harness.sentTexts[0], {
        name: "Omar",
        device: "iPhone · Safari",
        os: "iOS",
        client: "Safari",
        deviceType: "Mobile",
        userAgent: IPHONE_UA,
        ...UNAVAILABLE_LOCATION,
      });
      assertEquals(harness.geoIps, []);
      assertEquals(harness.scrubbedMetadata, [
        { signup_client: { platform: "web" } },
      ]);
    },
  );
});

Deno.test("handleTriggerNewUser: private client IP skips lookup and still delivers device details", async () => {
  await withRegistrationDeliveryHarness(
    {
      signup_client: {
        platform: "web",
        user_agent: MAC_UA,
        ip: "10.0.0.7",
        gateway_ip: "192.168.1.20",
      },
    },
    { status: 503, payload: { success: false } },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-private-ip",
        first_name: "Pia",
        email: "pia@example.com",
        email_verified: false,
        created_time: "2026-12-16T08:25:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(result.enrichment?.locationAvailable, false);
      assertEquals(harness.sentTexts.length, 1);
      const message = harness.sentTexts[0];
      assertDeliveredNotification(message, {
        name: "Pia",
        device: "macOS · Safari",
        os: "macOS",
        client: "Safari",
        deviceType: "Desktop",
        userAgent: MAC_UA,
        ...UNAVAILABLE_LOCATION,
      });
      assert(!message.includes("10.0.0.7"));
      assert(!message.includes("192.168.1.20"));
      assertEquals(harness.geoIps, []);
      assertEquals(harness.scrubbedMetadata, [
        { signup_client: { platform: "web", gateway_ip: "192.168.1.20" } },
      ]);
    },
  );
});

Deno.test("handleTriggerNewUser: OAuth signup polls the captured callback context and clears it after delivery", async () => {
  const capturedContext = {
    client_ip: "8.8.8.8",
    user_agent: WINDOWS_CHROME_UA,
    provider: "google",
    captured_at: "2026-12-16T09:00:00Z",
  };
  let getAttempts = 0;
  let clearCalls = 0;
  let clearUserId: unknown = null;

  await withRegistrationDeliveryHarness(
    {
      name: "OAuth User",
      full_name: "OAuth User",
      delivery_proof: true,
    },
    {
      payload: {
        success: true,
        latitude: 37.386,
        longitude: -122.0838,
        city: "Mountain View",
        region: "California",
        country: "United States",
        country_code: "US",
      },
    },
    async (harness) => {
      const result = await harness.deliver({
        id: "user-oauth",
        first_name: "OAuth",
        second_name: "User",
        email: "oauth@example.com",
        email_verified: true,
        created_time: "2026-12-16T09:00:00Z",
      });

      assertEquals(result.success, true);
      assertEquals(result.enrichment?.device, "Windows · Chrome");
      assertEquals(result.enrichment?.deviceInferred, true);
      assertEquals(
        result.enrichment?.location,
        "Mountain View, California, United States",
      );
      assertEquals(result.enrichment?.locationAvailable, true);
      // The first RPC sees a null context (profile trigger raced the hook);
      // the second poll returns the linked callback context.
      assertEquals(getAttempts, 2);
      assertEquals(
        harness.rpcCalls.filter((call) => call.fn === "get_oauth_signup_context")
          .length,
        2,
      );
      assertEquals(clearCalls, 1);
      assertEquals(clearUserId, "user-oauth");
      assertEquals(harness.sentTexts.length, 1);
      const message = harness.sentTexts[0];
      assertDeliveredNotification(message, {
        name: "OAuth User",
        device: "Windows · Chrome",
        os: "Windows",
        client: "Chrome",
        deviceType: "Desktop",
        userAgent: WINDOWS_CHROME_UA,
        location: "Mountain View, California, United States (approx. from IP)",
        city: "Mountain View",
        region: "California",
        country: "United States (US)",
        coordinates: "37.39, -122.08 (approx.)",
        source: "IP lookup",
      });
      assertStringIncludes(
        message,
        "Device:</b> Windows · Chrome (inferred from signup request)",
      );
      assert(!message.includes("8.8.8.8"));
      assertEquals(harness.geoIps, ["8.8.8.8"]);
      // OAuth context is never written back to auth metadata: the original
      // snapshot has no raw fields, so only the context row is cleared.
      assertEquals(harness.scrubbedMetadata, []);
      assertEquals(harness.rpcCalls.at(-1), {
        fn: "clear_oauth_signup_context",
        params: { p_user_id: "user-oauth" },
      });
    },
    {
      appMetadata: { provider: "google", providers: ["google"] },
      rpc: (fn, params) => {
        if (fn === "get_oauth_signup_context") {
          assertEquals(params, { p_user_id: "user-oauth" });
          getAttempts += 1;
          return Promise.resolve({
            data: getAttempts === 1 ? null : capturedContext,
            error: null,
          });
        }
        if (fn === "clear_oauth_signup_context") {
          clearCalls += 1;
          clearUserId = params.p_user_id;
          return Promise.resolve({ data: 1, error: null });
        }
        return Promise.reject(new Error(`Unexpected RPC: ${fn}`));
      },
    },
  );
});

Deno.test("registration OAuth helpers: provider detection, bounded polling and in-memory merge", async () => {
  const authData = await fetchRegistrationAuthData({
    supabase: {
      auth: {
        admin: {
          getUserById: () =>
            Promise.resolve({
              data: {
                user: {
                  app_metadata: { provider: "apple" },
                  user_metadata: { full_name: "Apple User" },
                },
              },
              error: null,
            }),
        },
      },
    },
  } as unknown as NotificationContext, "apple-user");
  assertEquals(authData.oauthProvider, "apple");
  assertEquals(authData.metadata.full_name, "Apple User");
  assertEquals(hasSignupClientMetadata(authData.metadata), false);
  assertEquals(needsOAuthSignupContext(authData.metadata, "apple"), true);
  assertEquals(
    needsOAuthSignupContext({ signup_client: { platform: "ios" } }, "google"),
    true,
  );
  assertEquals(
    needsOAuthSignupContext(
      { signup_client: { ip: "8.8.8.8", user_agent: "FoodShare/9.9.9" } },
      "google",
    ),
    false,
  );
  assertEquals(needsOAuthSignupContext({}, null), false);
  assertEquals(
    (await fetchRegistrationAuthData({
      supabase: {
        auth: {
          admin: {
            getUserById: () =>
              Promise.resolve({
                data: {
                  user: {
                    app_metadata: { provider: "email" },
                    user_metadata: { email: "a@example.com" },
                  },
                },
                error: null,
              }),
          },
        },
      },
    } as unknown as NotificationContext, "email-user")).oauthProvider,
    null,
  );

  let attempts = 0;
  const polled = await fetchOAuthSignupContext(
    {
      supabase: {
        rpc: (fn: string) => {
          assertEquals(fn, "get_oauth_signup_context");
          attempts += 1;
          return Promise.resolve({
            data: attempts === 1 ? null : {
              client_ip: "8.8.4.4",
              user_agent: "<script> ignored? no, raw UA </script>",
              provider: "google",
            },
            error: null,
          });
        },
      },
    } as unknown as NotificationContext,
    "oauth-user",
    {
      attempts: 2,
      intervalMs: 1,
      budgetMs: 200,
      rpcTimeoutMs: 50,
    },
  );
  assertEquals(attempts, 2);
  assertEquals(polled, {
    clientIp: "8.8.4.4",
    userAgent: "<script> ignored? no, raw UA </script>",
    provider: "google",
  });

  let missingAttempts = 0;
  const missing = await fetchOAuthSignupContext(
    {
      supabase: {
        rpc: () => {
          missingAttempts += 1;
          return Promise.resolve({ data: null, error: null });
        },
      },
    } as unknown as NotificationContext,
    "oauth-user",
    {
      attempts: 3,
      intervalMs: 1,
      budgetMs: 200,
      rpcTimeoutMs: 50,
    },
  );
  assertEquals(missing, null);
  assertEquals(missingAttempts, 3);

  const original = { name: "OAuth" };
  const merged = mergeOAuthSignupContext(original, {
    clientIp: "8.8.4.4",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36",
    provider: "google",
  });
  assertEquals(original, { name: "OAuth" });
  assertEquals(hasSignupClientMetadata(merged), true);
  assertEquals(merged.signup_client, {
    user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36",
    ip: "8.8.4.4",
    gateway_ip: "8.8.4.4",
    source: "gateway",
  });
  // Existing client-supplied fields are never overwritten.
  const preserved = mergeOAuthSignupContext({
    signup_client: { platform: "ios", user_agent: "FoodShare/9.9.9" },
  }, {
    clientIp: "8.8.4.4",
    userAgent: "Mozilla/5.0",
    provider: "google",
  });
  assertEquals(
    (preserved.signup_client as Record<string, unknown>).user_agent,
    "FoodShare/9.9.9",
  );

  // Clearing a missing/failed context is best effort and never throws.
  await clearOAuthSignupContext({
    supabase: {
      rpc: () => Promise.reject(new Error("rpc down")),
    },
  } as unknown as NotificationContext, "oauth-user");
});

Deno.test("kong/compose/migration: OAuth signup capture is wired end to end", async () => {
  const handler = await Deno.readTextFile(
    new URL("../../../volumes/api/plugins/oauth-signup-capture/handler.lua", import.meta.url),
  );
  const schema = await Deno.readTextFile(
    new URL("../../../volumes/api/plugins/oauth-signup-capture/schema.lua", import.meta.url),
  );
  const kongYml = await Deno.readTextFile(
    new URL("../../../volumes/api/kong.yml", import.meta.url),
  );
  const compose = await Deno.readTextFile(
    new URL("../../../compose.yaml", import.meta.url),
  );
  const migration = await Deno.readTextFile(
    new URL(
      "../../../supabase/migrations/20261216050000_oauth_signup_context.sql",
      import.meta.url,
    ),
  );

  assert(schema.includes('name = "oauth-signup-capture"'));
  assert(schema.includes("http://functions:9000/api-v1-auth/oauth-context"));
  assert(handler.includes("/auth/v1/callback$"));
  assert(handler.includes("/auth/v1/token$"));
  assert(handler.includes('query_value("grant_type") ~= "id_token"'));
  assert(handler.includes('header_ip("cf-connecting-ip")'));
  assert(handler.includes('header_ip("true-client-ip")'));
  assert(handler.includes('header_ip("x-real-ip")'));
  assert(handler.includes('forwarded_ip(kong.request.get_header("x-forwarded-for"))'));
  assert(handler.includes("if #ua > 500 then ua = string.sub(ua, 1, 500) end"));
  assert(handler.includes("local service_key = config.service_key"));
  assert(schema.includes("service_key = {"));
  assert(kongYml.includes("service_key: $SUPABASE_SERVICE_KEY"));
  assert(handler.includes("keepalive = false"));
  assert(handler.includes("pcall(function()"));
  assert(handler.includes("token_subject(body.id_token)"));

  const callbackSection = kongYml.slice(
    kongYml.indexOf("name: auth-v1-open-callback"),
    kongYml.indexOf("name: auth-v1-open-authorize"),
  );
  assert(callbackSection.includes("- name: oauth-signup-capture"));
  assert(callbackSection.includes("/auth/v1/callback"));
  const secureAuthSection = kongYml.slice(
    kongYml.indexOf("name: auth-v1\n"),
    kongYml.indexOf("- name: key-auth"),
  );
  assert(secureAuthSection.includes("- name: oauth-signup-capture"));
  assert(secureAuthSection.includes("endpoint: http://functions:9000/api-v1-auth/oauth-context"));

  assert(
    compose.includes(
      "./volumes/api/plugins/oauth-signup-capture:/usr/local/share/lua/5.1/kong/plugins/oauth-signup-capture:ro,z",
    ),
  );
  assert(compose.includes("prometheus,oauth-signup-capture"));
  assert(compose.includes('GOTRUE_HOOK_AFTER_USER_CREATED_ENABLED: "true"'));
  assert(
    compose.includes(
      'GOTRUE_HOOK_AFTER_USER_CREATED_URI: "pg-functions://postgres/public/link_oauth_signup_context"',
    ),
  );

  assert(migration.includes("CREATE TABLE IF NOT EXISTS public.oauth_signup_context"));
  assert(migration.includes("ENABLE ROW LEVEL SECURITY"));
  assert(
    migration.includes(
      "REVOKE ALL ON TABLE public.oauth_signup_context FROM PUBLIC, anon, authenticated",
    ),
  );
  assert(migration.includes("FUNCTION public.record_oauth_signup_context"));
  assert(migration.includes("EXISTS (SELECT 1 FROM auth.flow_state WHERE id = $1)"));
  assert(migration.includes("GRANT USAGE ON SCHEMA public TO supabase_auth_admin"));
  assert(migration.includes("FUNCTION public.link_oauth_signup_context(p_input jsonb)"));
  assert(migration.includes("RETURNS json"));
  assert(migration.includes("to_regclass('auth.flow_state')"));
  assert(migration.includes("ident->>'id'"));
  assert(migration.includes("FUNCTION public.get_oauth_signup_context(p_user_id uuid)"));
  assert(migration.includes("FUNCTION public.clear_oauth_signup_context(p_user_id uuid)"));
  assert(migration.includes("FUNCTION public.prune_oauth_signup_context()"));
  assert(migration.includes("oauth-signup-context-prune"));
});

Deno.test("kong.yml: signup capture selects edge headers and the nearest forwarded hop", async () => {
  const src = await Deno.readTextFile(
    new URL("../../../volumes/api/kong.yml", import.meta.url),
  );
  const start = src.indexOf("- name: pre-function");
  const end = src.indexOf("- name: key-auth");
  assert(start !== -1 && end > start, "signup pre-function missing");
  const preFunction = src.slice(start, end);
  let previous = -1;
  for (const header of ["cf-connecting-ip", "true-client-ip", "x-real-ip", "x-forwarded-for"]) {
    const position = preFunction.indexOf(`"${header}"`, previous + 1);
    assert(
      position > previous,
      `${header} must be checked after the previous client IP header`,
    );
    previous = position;
  }
  assert(preFunction.includes('header_ip("cf-connecting-ip")'));
  assert(preFunction.includes('header_ip("true-client-ip")'));
  assert(preFunction.includes('header_ip("x-real-ip")'));
  assert(
    preFunction.includes('forwarded_ip(kong.request.get_header("x-forwarded-for"))'),
  );
  assert(preFunction.includes('string.gmatch(value, "[^,]+")'));
  assert(preFunction.includes("local function is_ipv4"));
  assert(preFunction.includes("local function is_ipv6"));
  assert(preFunction.includes("local function valid_groups"));
  assert(
    preFunction.includes(
      'if not string.match(value, "^[%x:]+$") then return false end',
    ),
  );
  assert(preFunction.includes("return left + right < 8"));
  assert(preFunction.includes('string.match(path, "/otp$")'));
  assert(preFunction.includes('string.match(path, "/magiclink$")'));
  assert(
    preFunction.includes("if #ua > 500 then ua = string.sub(ua, 1, 500) end"),
  );
  assert(
    preFunction.includes(
      'if type(client.user_agent) == "string" and #client.user_agent > 500 then',
    ),
  );
  assert(
    preFunction.includes("client.user_agent = string.sub(client.user_agent, 1, 500)"),
  );
});

Deno.test("signup delivery proofs are limited to the deployment simulator addresses", () => {
  for (const mode of ["", "native-", "web-"]) {
    const address = `success+signup-${mode}capture-20261217024902@simulator.amazonses.com`;
    assert(isRegistrationDeliveryProbe(address, true));
    assert(isRegistrationDeliveryProbe(address, "true"));
    assert(!isRegistrationDeliveryProbe(address, false));
    assert(!isRegistrationDeliveryProbe(`${address}.example.org`, true));
  }
  const oauth = "success+signup-capture-202612170249022@simulator.amazonses.com";
  assert(isRegistrationDeliveryProbe(oauth, true));
  assert(isSyntheticRegistration(oauth.toUpperCase()));
  assert(isSyntheticRegistration("success+notifier-check-123@simulator.amazonses.com"));
  assert(isSyntheticRegistration("canary-notify-123@foodshare.club"));
  assert(isSyntheticRegistration("notif-e2e-t88511c6f@simulator.amazonses.com"));
  assert(isSyntheticRegistration("any-local-part@simulator.amazonses.com"));
  assert(isSyntheticRegistration("tamerlanium+fsverify42@gmail.com"));
  assert(!isSyntheticRegistration("tamerlanium+fsverifyX@gmail.com"));
  assert(!isSyntheticRegistration("real@notsimulator.amazonses.com"));
  assert(!isSyntheticRegistration("canary-notify-news@foodshare.club"));
  assert(!isSyntheticRegistration(`${oauth}.example.org`));
  assert(!isRegistrationDeliveryProbe("member@example.org", true));
  assert(!isRegistrationDeliveryProbe(undefined, true));
});
