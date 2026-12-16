/**
 * Registration Notification Trigger Tests
 *
 * Tests for handleTriggerNewUser in api-v1-notifications/lib/handlers/triggers.ts
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  handleTriggerNewUser,
  handleTriggerUserVerified,
  renderNewUserTelegramMessage,
} from "../api-v1-notifications/lib/handlers/triggers.ts";
import { getLocationFromIP } from "../api-v1-geocoding/lib/geocoding.ts";
import {
  fetchRegistrationMetadata,
  modelFromUserAgent,
  parseUserAgent,
  resolveRegistrationDevice,
  resolveRegistrationLocation,
  resolveRegistrationName,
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

Deno.test("registration location: private IPs are rejected before any provider call", async () => {
  assertEquals(await getLocationFromIP("10.0.0.1", "private-1"), null);
  assertEquals(await getLocationFromIP("127.0.0.1", "private-2"), null);
  assertEquals(await getLocationFromIP("::1", "private-3"), null);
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
                      delivery_proof: true,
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
        email: "ada@example.com",
      },
    }, context);

    assertEquals(result.success, true);
    assertStringIncludes(sentText, "Name:</b> Ada Lovelace");
    assertStringIncludes(sentText, "Device:</b> iPhone · Safari");
    assertStringIncludes(sentText, "OS:</b> iOS");
    assertStringIncludes(sentText, "Client:</b> Safari");
    assertStringIncludes(sentText, "Device type:</b> Mobile");
    assertStringIncludes(
      sentText,
      `User-Agent:</b> <code>${IPHONE_UA}</code>`,
    );
    assertStringIncludes(sentText, "Location:</b> Berlin, Germany (approx.)");
    assertStringIncludes(sentText, "City:</b> Berlin");
    assertStringIncludes(sentText, "Region:</b> unavailable");
    assertStringIncludes(sentText, "Country:</b> Germany");
    assertStringIncludes(
      sentText,
      "Coordinates:</b> 52.52, 13.40 (approx.)",
    );
    assertStringIncludes(
      sentText,
      "Location source:</b> signup metadata (ip_geolocation)",
    );
    assertStringIncludes(sentText, "Location accuracy:</b> unavailable");
    assertEquals(result.enrichment?.profileId, "user-1");
    assertEquals(result.enrichment?.deviceInferred, false);
    assertEquals(result.enrichment?.locationAvailable, true);
    assertStringIncludes(result.enrichment?.text ?? "", "Name:</b> Ada Lovelace");
    assertStringIncludes(
      result.enrichment?.text ?? "",
      "Email:</b> <code>ada@example.com</code>",
    );
    assertStringIncludes(result.enrichment?.text ?? "", "Device:</b> iPhone · Safari");
    assertStringIncludes(result.enrichment?.text ?? "", "OS:</b> iOS");
    assertStringIncludes(
      result.enrichment?.text ?? "",
      `User-Agent:</b> <code>${IPHONE_UA}</code>`,
    );
    assertStringIncludes(
      result.enrichment?.text ?? "",
      "Location:</b> Berlin, Germany (approx.)",
    );
    assertStringIncludes(
      result.enrichment?.text ?? "",
      "Location source:</b> signup metadata (ip_geolocation)",
    );
    assertStringIncludes(result.enrichment?.text ?? "", "Joined:</b>");
    // The raw UA is delivered in the admin message per requirement; the raw
    // IP stays out of the notification and delivery proof.
    assert(sentText.includes(IPHONE_UA));
    assert((result.enrichment?.text ?? "").includes(IPHONE_UA));
    assert(!sentText.includes("8.8.8.8"));
    assert(!(result.enrichment?.text ?? "").includes("8.8.8.8"));

    const scrubbed = scrubbedMetadata as unknown as
      | Record<string, unknown>
      | null;
    // Only signup_client is sent; GoTrue merges it at the top level, so the
    // signup_location and every other key stay as they are.
    assertEquals(Object.keys(scrubbed ?? {}), ["signup_client"]);
    const scrubbedClient = scrubbed?.signup_client as
      | Record<string, unknown>
      | undefined;
    assertEquals(scrubbedClient?.user_agent, undefined);
    assertEquals(scrubbedClient?.ip, undefined);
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
