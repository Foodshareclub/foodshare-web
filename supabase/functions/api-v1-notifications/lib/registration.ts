/**
 * Registration enrichment for the new-user admin notification.
 *
 * The database trigger only sends the `public.profiles` row. Full name,
 * device and signup location are captured in `auth.users.raw_user_meta_data`,
 * so the trigger handler reads them with the service-role admin client and
 * folds them into the Telegram message.
 *
 * Metadata contract (all fields optional, clients own what they send):
 *
 * ```json
 * {
 *   "signup_client": {
 *     "platform": "web",
 *     "ip": "203.0.113.10",
 *     "user_agent": "Mozilla/5.0 ...",
 *     "app_version": "1.4.0",
 *     "device_model": "Pixel 8"
 *   },
 *   "signup_location": {
 *     "latitude": 34.05,
 *     "longitude": -118.24,
 *     "city": "Los Angeles",
 *     "region": "California",
 *     "country": "United States",
 *     "country_code": "US",
 *     "source": "browser_geolocation",
 *     "accuracy": 15,
 *     "captured_at": "2026-07-24T08:30:00.000Z"
 *   }
 * }
 * ```
 *
 * The Kong gateway fills missing `signup_client` fields from the signup
 * request, including for native clients that send a model but no user agent
 * or IP. It marks a captured device with `"source": "gateway"`; the notifier
 * labels that device as inferred. The gateway also stamps the verified
 * connection IP as `gateway_ip` and the notifier prefers it for native
 * signups; web signups prefer the browser IP. The gateway captures the raw
 * request user agent and nearest proxy IP; the notifier parses the agent into
 * browser or client, OS and device type, renders the raw agent and the
 * structured location (city, region, country, coordinates, source, accuracy)
 * in the admin message, and removes the raw agent and `ip` from
 * `signup_client` and clears `signup_location` in auth metadata after
 * sending (Kong's `gateway_ip` stays for the signup velocity trigger and the
 * deploy probe cleanup). The raw IP is never rendered. Native
 * platform and app-version metadata keep the FoodShare client label and
 * device type even when the User-Agent is a library token such as OkHttp.
 *
 * `signup_location` is optional client metadata. Device/GPS coordinates win
 * for native and web signups and keep four decimals plus optional accuracy;
 * IP lookups and approximate region data keep two decimals. IP lookups fail
 * over across two HTTPS providers inside a 2.5 s total budget. No location is
 * invented when neither a stored location nor an IP is available.
 *
 * @module api-v1-notifications/lib/registration
 */

import type { NewUserWebhookRecord, NotificationContext } from "./types.ts";
import { getLocationFromIP } from "../../api-v1-geocoding/lib/geocoding.ts";
import { isPublicIp, isValidIpLiteral } from "../../_shared/ip.ts";

export type RegistrationMetadata = Record<string, unknown>;

export type RegistrationDeviceType =
  | "Mobile"
  | "Tablet"
  | "Desktop"
  | "Bot"
  | "Unknown";

export interface UserAgentInfo {
  os: string | null;
  browser: string | null;
  app: string | null;
  deviceType: RegistrationDeviceType;
}

export interface RegistrationDevice {
  label: string;
  /** True when the gateway derived the device from the signup request. */
  inferred?: boolean;
  /** Browser or native app name; null when not reported. */
  client: string | null;
  /** Operating system; null when not reported. */
  os: string | null;
  /** Device form factor derived from metadata and User-Agent. */
  deviceType: RegistrationDeviceType;
  /** Raw User-Agent string from the signup request; null when not reported. */
  userAgent: string | null;
}

export interface RegistrationCoordinates {
  latitude: number;
  longitude: number;
}

export type RegistrationLocationPrecision = "device" | "approximate";

export interface RegistrationLocation {
  label: string;
  kind: "region" | "coordinates";
  source: "signup_metadata" | "ip_lookup";
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  coordinates: RegistrationCoordinates | null;
  /** Client-reported origin from signup_location.source, when present. */
  sourceDetail: string | null;
  /** Device/GPS coordinates are close-match; IP and region-only data are approximate. */
  precision: RegistrationLocationPrecision;
  /** Client-reported horizontal accuracy in meters, when present. */
  accuracyMeters: number | null;
}

export interface RegistrationEnrichment {
  fullName: string;
  device: RegistrationDevice | null;
  location: RegistrationLocation | null;
}

export type LocationLookup = (
  ipAddress: string,
  requestId: string,
) => Promise<
  {
    latitude: number;
    longitude: number;
    city?: string;
    region?: string;
    country?: string;
    countryCode?: string;
  } | null
>;

const MAX_NAME_LENGTH = 160;
const MAX_LABEL_LENGTH = 120;
const MAX_MODEL_LENGTH = 40;
const MAX_OS_LENGTH = 40;
const MAX_CLIENT_LENGTH = 80;
const MAX_USER_AGENT_LENGTH = 500;
const MAX_LOCATION_SOURCE_LENGTH = 40;

function stringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed : null;
}

function flattenControlCharacters(value: string): string {
  let result = "";
  let pendingSpace = false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029
    ) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      result += " ";
      pendingSpace = false;
    }
    result += char;
  }
  return result.trim();
}

/**
 * Keep the raw User-Agent readable but flatten line breaks and other control
 * characters. A client can set this metadata directly, so an embedded newline
 * could otherwise spoof extra lines in the admin message.
 */
function rawStringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = flattenControlCharacters(value);
  return cleaned.length > 0 ? cleaned : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function sanitizeAccuracyMeters(value: number | null): number | null {
  if (
    value === null || !Number.isFinite(value) || value < 0 || value > 100000
  ) {
    return null;
  }
  return Number(value.toFixed(1));
}

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/**
 * Best available full name: the profile row wins, metadata fills the gaps
 * (SSO/app signups often only send `name` or `full_name`).
 */
export function resolveRegistrationName(
  record: NewUserWebhookRecord,
  metadata: RegistrationMetadata = {},
): string {
  const first = stringValue(record.first_name) ??
    stringValue(metadata.first_name);
  const last = stringValue(record.second_name) ??
    stringValue(metadata.last_name);
  const combined = [first, last].filter(Boolean).join(" ");

  const name = combined ||
    stringValue(metadata.full_name) ||
    stringValue(metadata.name) ||
    stringValue(record.nickname) ||
    "New User";

  return name.slice(0, MAX_NAME_LENGTH);
}

const BOT_UA =
  /bot(?:[\/\s;)]|$)|crawler|spider|slurp|facebookexternalhit|headlesschrome|curl\/|wget\/|python-requests|okhttp\//i;
const TABLET_HINT = /iPad|Tablet|PlayBook|\bTab\b|SM-[TX]\d|Pixel Tablet|Nexus (?:7|9|10)\b/i;

function classifyDeviceType(
  ua: string,
  nativeApp: boolean,
): RegistrationDeviceType {
  if (BOT_UA.test(ua)) return "Bot";
  if (TABLET_HINT.test(ua)) return "Tablet";
  if (/iPhone|iPod|Windows Phone|IEMobile|Opera Mini/i.test(ua)) {
    return "Mobile";
  }
  if (/\bMobile\b/i.test(ua)) return "Mobile";
  // Android browser UAs omit "Mobile" on tablets; the native app UA can
  // omit it on phones too, so only browser UAs use that convention.
  if (/Android/i.test(ua)) return nativeApp ? "Mobile" : "Tablet";
  if (/Windows NT|Macintosh|Mac OS X|CrOS|Linux/i.test(ua)) return "Desktop";
  return "Unknown";
}

/**
 * Lightweight User-Agent parser. It only reports what the string actually
 * says — no inference from locale, and no external device database.
 */
export function parseUserAgent(userAgent: string): UserAgentInfo {
  const ua = userAgent.slice(0, MAX_USER_AGENT_LENGTH);

  let os: string | null = null;
  if (/iPhone|iPod/i.test(ua)) os = "iOS";
  else if (/iPad/i.test(ua)) os = "iPadOS";
  // Windows Phone UAs carry an Android compatibility token; check the real
  // platform before Android.
  else if (/Windows Phone|IEMobile/i.test(ua)) os = "Windows Phone";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows NT/i.test(ua)) os = "Windows";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser: string | null = null;
  if (/Edg(?:A|iOS)?\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/SamsungBrowser\//i.test(ua)) browser = "Samsung Internet";
  else if (/FxiOS\/|Firefox\//i.test(ua)) browser = "Firefox";
  else if (/CriOS\/|Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  const appMatch = /FoodShare(?:\s+app)?\/(\d+(?:\.\d+)*)/i.exec(ua);
  const app = appMatch
    ? `FoodShare ${appMatch[1]}`
    : (/FoodShare/i.test(ua) ? "FoodShare app" : null);

  return {
    os,
    browser: app ? null : browser,
    app,
    deviceType: classifyDeviceType(ua, app !== null),
  };
}

function normalizePlatform(platform: string | null): string | null {
  if (!platform) return null;
  const lower = platform.toLowerCase();
  if (lower === "web") return "Web";
  if (lower === "ios" || lower === "iphone") return "iOS";
  if (lower === "ipad" || lower === "ipados") return "iPadOS";
  if (lower === "android") return "Android";
  if (lower === "app" || lower === "native") return "Native app";
  return platform.slice(0, 40);
}

/**
 * Device model the User-Agent names, if any. It never guesses: an Android UA
 * carries the model between the OS version and the build marker, and Apple
 * UAs name the product directly.
 */
export function modelFromUserAgent(userAgent: string): string | null {
  const ua = userAgent.slice(0, MAX_USER_AGENT_LENGTH);
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/iPod/i.test(ua)) return "iPod";
  const android = /Android[^;)]*;\s*([^;)]+?)(?:\s+Build[^;)]*)?[;)]/i.exec(ua);
  const model = android?.[1]?.trim().replace(/\s+Build\/?.*$/i, "").trim();
  // "wv" means an Android WebView and "K" is Chrome's reduced UA model
  // placeholder; neither names a real device model.
  if (!model || /^(?:wv|k)$/i.test(model)) return null;
  return model.slice(0, 40);
}

function cleanVersion(version: string | null): string | null {
  if (!version) return null;
  const cleaned = version.trim().replace(/^v/i, "");
  return cleaned.length > 0 ? cleaned.slice(0, 20) : null;
}

function platformOs(platform: string | null): string | null {
  if (platform === "iOS" || platform === "iPadOS" || platform === "Android") {
    return platform;
  }
  return null;
}

function deviceTypeFromMetadata(
  platform: string | null,
  model: string | null,
): RegistrationDeviceType {
  if (
    platform === "iPadOS" ||
    (model !== null && TABLET_HINT.test(model))
  ) {
    return "Tablet";
  }
  if (
    platform === "iOS" || platform === "Android" ||
    (platform === "Native app" && model !== null) ||
    (model !== null && /iPhone|iPod/i.test(model))
  ) {
    return "Mobile";
  }
  return "Unknown";
}

/**
 * Device identity from client metadata plus the request User-Agent. Always
 * returns a device object: missing fields are null and render as explicit
 * "unavailable" markers, never silently omitted.
 */
export function resolveRegistrationDevice(
  record: NewUserWebhookRecord,
  metadata: RegistrationMetadata = {},
): RegistrationDevice {
  const telegramId = record.telegram_id;
  if (telegramId !== undefined && telegramId !== null && String(telegramId)) {
    return {
      label: "Telegram bot",
      client: "Telegram bot",
      os: null,
      deviceType: "Bot",
      userAgent: null,
    };
  }

  const client = objectValue(metadata.signup_client);
  const userAgent = rawStringValue(client.user_agent)
    ?.slice(0, MAX_USER_AGENT_LENGTH) ?? null;
  const platform = normalizePlatform(stringValue(client.platform));
  const appVersion = cleanVersion(stringValue(client.app_version));
  const model = (stringValue(client.device_model) ??
    (userAgent ? modelFromUserAgent(userAgent) : null))
    ?.slice(0, MAX_MODEL_LENGTH) ?? null;
  const inferred = stringValue(client.source)?.toLowerCase() === "gateway";

  if (!userAgent && !platform && !model && !appVersion) {
    return {
      label: "Unknown device (not reported)",
      client: null,
      os: null,
      deviceType: "Unknown",
      userAgent: null,
    };
  }

  const parsed = userAgent ? parseUserAgent(userAgent) : null;
  const nativePlatform = platform === "iOS" || platform === "iPadOS" ||
    platform === "Android" || platform === "Native app";
  // Native HTTP libraries such as OkHttp send a library User-Agent. Explicit
  // native metadata (including generic platform "app" or a model/version
  // without a platform) keeps the FoodShare identity and prevents a Bot label.
  const libraryToken = parsed?.deviceType === "Bot" && parsed.app === null &&
    parsed.browser === null;
  const nativeClient = nativePlatform ||
    (platform !== "Web" && libraryToken &&
      (model !== null || appVersion !== null));
  // A real browser UA keeps its browser identity even when native platform
  // metadata is present.
  const appLabel = parsed?.app
    ? (appVersion ? `FoodShare ${appVersion}` : parsed.app)
    : nativeClient && !parsed?.browser
    ? (appVersion ? `FoodShare ${appVersion}` : (nativePlatform ? "FoodShare app" : null))
    : null;
  const os = (parsed?.os ?? platformOs(platform))?.slice(0, MAX_OS_LENGTH) ??
    null;
  let deviceType: RegistrationDeviceType = parsed?.deviceType ?? "Unknown";
  const metadataType = deviceTypeFromMetadata(platform, model);
  if (deviceType === "Unknown") {
    deviceType = metadataType;
  } else if (deviceType === "Bot" && nativeClient) {
    if (metadataType !== "Unknown") {
      deviceType = metadataType;
    } else if (model !== null && !TABLET_HINT.test(model)) {
      deviceType = "Mobile";
    } else {
      deviceType = "Unknown";
    }
  } else if (deviceType === "Mobile" && metadataType === "Tablet") {
    // A tablet model in the metadata overrides the native app UA convention.
    deviceType = "Tablet";
  }
  const clientName = (appLabel ?? parsed?.browser)?.slice(0, MAX_CLIENT_LENGTH) ??
    null;

  const parts: string[] = [];
  if (model) parts.push(model);
  else if (parsed?.os) parts.push(parsed.os);
  else if (platform) parts.push(platform);
  if (appLabel) parts.push(appLabel);
  else if (parsed?.browser) parts.push(parsed.browser);
  if (appVersion && !appLabel) parts.push(`v${appVersion}`);

  const fallback = deviceType === "Bot" ? "Bot" : "Unknown device (not reported)";
  const label = (parts.join(" · ") || fallback).slice(0, MAX_LABEL_LENGTH);
  return {
    label,
    ...(inferred ? { inferred: true } : {}),
    client: clientName,
    os,
    deviceType,
    userAgent,
  };
}

interface StoredSignupLocation {
  latitude: number | null;
  longitude: number | null;
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  source: string | null;
  accuracyMeters: number | null;
}

function extractSignupLocation(
  metadata: RegistrationMetadata,
): StoredSignupLocation | null {
  const location = objectValue(metadata.signup_location);
  const latitude = numberValue(location.latitude) ??
    numberValue(location.lat);
  const longitude = numberValue(location.longitude) ??
    numberValue(location.lon) ?? numberValue(location.lng);
  const city = stringValue(location.city);
  const region = stringValue(location.region) ??
    stringValue(location.region_name);
  const country = stringValue(location.country);
  const countryCode = stringValue(location.country_code) ??
    stringValue(location.countryCode);
  const source = stringValue(location.source)?.slice(
    0,
    MAX_LOCATION_SOURCE_LENGTH,
  ) ?? null;
  const accuracy = numberValue(location.accuracy) ??
    numberValue(location.accuracy_m);
  const accuracyMeters = sanitizeAccuracyMeters(accuracy);

  if (
    latitude === null && longitude === null && !city && !region && !country &&
    !countryCode
  ) {
    return null;
  }

  return {
    latitude,
    longitude,
    city,
    region,
    country,
    countryCode,
    source,
    accuracyMeters,
  };
}

function extractSignupIp(metadata: RegistrationMetadata): string | null {
  const client = objectValue(metadata.signup_client);
  const platform = stringValue(client.platform)?.toLowerCase() ?? null;
  const direct = stringValue(client.ip);
  const gateway = stringValue(client.gateway_ip);
  // Native clients never send an IP of their own; the gateway stamps the
  // connection IP and wins over a client-supplied one. Web signups call auth
  // from the Next server, so the browser IP forwarded by that action is the
  // close-match signal and gateway_ip is only a fallback. Prefer the first
  // public literal in that order so a malformed forwarded hop cannot hide a
  // valid gateway IP and drop the location.
  const ordered = platform === "web" ? [direct, gateway] : [gateway, direct];
  const firstPublic = ordered.find((candidate) => candidate !== null && isPublicIp(candidate));
  if (firstPublic) return firstPublic;
  return ordered.find((candidate) => candidate !== null && isValidIpLiteral(candidate)) ?? null;
}

const MAX_REGION_PART = 60;
const MAX_REGION_LABEL = 120;

function formatRegion(
  city: string | null,
  region: string | null,
  country: string | null,
  countryCode: string | null,
): string | null {
  const safeCity = city?.slice(0, MAX_REGION_PART) ?? null;
  const safeRegion = region?.slice(0, MAX_REGION_PART) ?? null;
  const safeCountry = country?.slice(0, MAX_REGION_PART) ?? null;
  const safeCode = countryCode?.slice(0, 8) ?? null;

  const parts: string[] = [];
  if (safeCity) parts.push(safeCity);
  if (safeRegion && safeRegion !== safeCity) parts.push(safeRegion);
  if (safeCountry && safeCountry !== safeCity && safeCountry !== safeRegion) {
    parts.push(safeCountry);
  } else if (!safeCountry && safeCode) parts.push(safeCode.toUpperCase());
  return parts.length > 0 ? parts.join(", ").slice(0, MAX_REGION_LABEL) : null;
}

interface LocationInput {
  latitude: number | null;
  longitude: number | null;
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
}

const DEVICE_LOCATION_SOURCE =
  /(gps|device|precise|browser_geolocation|fused|location_services|core_location)/i;

function locationPrecision(
  sourceDetail: string | null,
): RegistrationLocationPrecision {
  if (!sourceDetail) return "approximate";
  const source = sourceDetail.trim().toLowerCase();
  if (source.includes("ip")) return "approximate";
  return DEVICE_LOCATION_SOURCE.test(source) ? "device" : "approximate";
}

function validCoordinates(
  latitude: number | null,
  longitude: number | null,
  precision: RegistrationLocationPrecision,
): RegistrationCoordinates | null {
  if (latitude === null || longitude === null) return null;
  if (
    !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    latitude < -90 || latitude > 90 ||
    longitude < -180 || longitude > 180
  ) {
    return null;
  }
  const decimals = precision === "device" ? 4 : 2;
  return {
    latitude: Number(latitude.toFixed(decimals)),
    longitude: Number(longitude.toFixed(decimals)),
  };
}

function formatCoordinates(
  coordinates: RegistrationCoordinates,
  precision: RegistrationLocationPrecision,
): string {
  const decimals = precision === "device" ? 4 : 2;
  return `${coordinates.latitude.toFixed(decimals)}, ${coordinates.longitude.toFixed(decimals)}`;
}

function buildRegistrationLocation(
  input: LocationInput,
  locationSource: RegistrationLocation["source"],
  sourceDetail: string | null,
  precision: RegistrationLocationPrecision = "approximate",
  accuracyMeters: number | null = null,
): RegistrationLocation | null {
  const city = input.city?.slice(0, MAX_REGION_PART) ?? null;
  const region = input.region?.slice(0, MAX_REGION_PART) ?? null;
  const country = input.country?.slice(0, MAX_REGION_PART) ?? null;
  const countryCode = input.countryCode?.slice(0, 8).toUpperCase() ?? null;
  const safeAccuracy = sanitizeAccuracyMeters(accuracyMeters);
  const coordinates = validCoordinates(
    input.latitude,
    input.longitude,
    precision,
  );
  const label = formatRegion(city, region, country, countryCode);

  if (label) {
    return {
      label,
      kind: "region",
      source: locationSource,
      city,
      region,
      country,
      countryCode,
      coordinates,
      sourceDetail,
      precision,
      accuracyMeters: safeAccuracy,
    };
  }
  if (coordinates) {
    return {
      label: formatCoordinates(coordinates, precision),
      kind: "coordinates",
      source: locationSource,
      city,
      region,
      country,
      countryCode,
      coordinates,
      sourceDetail,
      precision,
      accuracyMeters: safeAccuracy,
    };
  }
  return null;
}

const REGISTRATION_GEO_TIMEOUT_MS = 2500;

async function lookupRegistrationLocation(
  ipAddress: string,
  options: { lookup?: LocationLookup; requestId?: string; timeoutMs?: number },
): Promise<RegistrationLocation | null> {
  const lookup = options.lookup ?? getLocationFromIP;
  try {
    const geo = await withTimeout(
      lookup(ipAddress, options.requestId ?? "registration"),
      options.timeoutMs ?? REGISTRATION_GEO_TIMEOUT_MS,
    );
    if (!geo) return null;

    return buildRegistrationLocation(
      {
        latitude: typeof geo.latitude === "number" ? geo.latitude : null,
        longitude: typeof geo.longitude === "number" ? geo.longitude : null,
        city: geo.city ?? null,
        region: geo.region ?? null,
        country: geo.country ?? null,
        countryCode: geo.countryCode ?? null,
      },
      "ip_lookup",
      null,
      "approximate",
      null,
    );
  } catch {
    return null;
  }
}

/**
 * Signup location, preferring the closest available signal.
 *
 * A stored `signup_location` wins for native clients (it came from the
 * device's own network) and for web clients when it carries device/GPS
 * precision. Approximate web metadata is a fallback behind the browser-IP
 * lookup. Native IP lookups prefer Kong's gateway-stamped `gateway_ip` over a
 * client-supplied `ip`; web lookups prefer the forwarded browser IP. Device
 * coordinates keep four decimals (~11 m) and IP coordinates two decimals
 * (~1 km). The lookup is bounded at 2.5 s total and each provider is tried at
 * most once, so a slow provider cannot hold the notification open.
 */
export async function resolveRegistrationLocation(
  metadata: RegistrationMetadata,
  options: {
    lookup?: LocationLookup;
    requestId?: string;
    timeoutMs?: number;
  } = {},
): Promise<RegistrationLocation | null> {
  const client = objectValue(metadata.signup_client);
  const ipAddress = extractSignupIp(metadata);
  const platform = stringValue(client.platform)?.toLowerCase() ?? null;
  const stored = extractSignupLocation(metadata);
  const storedPrecision = locationPrecision(stored?.source ?? null);
  const formatted = stored
    ? buildRegistrationLocation(
      stored,
      "signup_metadata",
      stored.source,
      storedPrecision,
      stored.accuracyMeters,
    )
    : null;
  const web = platform === "web";
  const storedIsCloseMatch = formatted !== null &&
    storedPrecision === "device" && formatted.coordinates !== null;

  // Keep device/GPS coordinates ahead of an IP estimate; for web, an
  // approximate stored region still yields to the browser-IP lookup.
  if (formatted && (!web || storedIsCloseMatch || !ipAddress)) {
    return formatted;
  }

  if (ipAddress) {
    const lookedUp = await lookupRegistrationLocation(ipAddress, options);
    if (lookedUp) return lookedUp;
  }

  return formatted;
}

const ADMIN_CALL_TIMEOUT_MS = 2000;

function withTimeout<T>(value: PromiseLike<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    Promise.resolve(value).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface RegistrationAuthSnapshot {
  metadata: RegistrationMetadata;
  /** External OAuth provider from GoTrue's `app_metadata.provider`, if any. */
  oauthProvider: string | null;
}

export interface OAuthSignupContext {
  clientIp: string | null;
  userAgent: string | null;
  provider: string | null;
}

const OAUTH_CONTEXT_POLL_ATTEMPTS = 5;
const OAUTH_CONTEXT_POLL_INTERVAL_MS = 250;
const OAUTH_CONTEXT_BUDGET_MS = 1500;
const OAUTH_CONTEXT_RPC_TIMEOUT_MS = 750;

function oauthProviderFromAppMetadata(value: unknown): string | null {
  const provider = stringValue(value)?.toLowerCase() ?? null;
  if (!provider) return null;
  if (provider === "email" || provider === "phone" || provider === "anonymous") {
    return null;
  }
  return provider.slice(0, 64);
}

export function hasSignupClientMetadata(
  metadata: RegistrationMetadata,
): boolean {
  return Object.keys(objectValue(metadata.signup_client)).length > 0;
}

/**
 * True when an OAuth provider registration lacks the gateway-captured network
 * fields. A partial signup_client (for example platform only) still needs the
 * callback context so the notifier can fill the missing IP and User-Agent.
 */
export function needsOAuthSignupContext(
  metadata: RegistrationMetadata,
  oauthProvider: string | null,
): boolean {
  if (!oauthProvider) return false;
  const client = objectValue(metadata.signup_client);
  return !stringValue(client.user_agent) || !stringValue(client.ip);
}

/**
 * Reads the auth user's metadata and provider with the service-role client
 * that already backs the notification function. Failures are non-fatal: the
 * notification still goes out with whatever the profile row contains.
 */
export async function fetchRegistrationAuthData(
  context: Pick<NotificationContext, "supabase">,
  userId: string | undefined,
): Promise<RegistrationAuthSnapshot> {
  if (!userId) return { metadata: {}, oauthProvider: null };
  try {
    const admin = context.supabase?.auth?.admin;
    if (!admin?.getUserById) return { metadata: {}, oauthProvider: null };
    const { data, error } = await withTimeout(
      admin.getUserById(userId),
      ADMIN_CALL_TIMEOUT_MS,
    );
    const user = data?.user as
      | {
        user_metadata?: Record<string, unknown>;
        app_metadata?: Record<string, unknown>;
      }
      | undefined;
    const oauthProvider = oauthProviderFromAppMetadata(
      objectValue(user?.app_metadata).provider,
    );
    if (error || !user?.user_metadata) {
      return { metadata: {}, oauthProvider };
    }
    return { metadata: { ...user.user_metadata }, oauthProvider };
  } catch {
    return { metadata: {}, oauthProvider: null };
  }
}

export async function fetchRegistrationMetadata(
  context: Pick<NotificationContext, "supabase">,
  userId: string | undefined,
): Promise<RegistrationMetadata> {
  return (await fetchRegistrationAuthData(context, userId)).metadata;
}

function parseOAuthSignupContext(data: unknown): OAuthSignupContext | null {
  let value = data;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const rawIp = stringValue(record.client_ip);
  const clientIp = rawIp && isValidIpLiteral(rawIp) ? rawIp : null;
  const userAgent = rawStringValue(record.user_agent)
    ?.slice(0, MAX_USER_AGENT_LENGTH) ?? null;
  if (!clientIp && !userAgent) return null;
  const provider = stringValue(record.provider)?.toLowerCase().slice(0, 64) ??
    null;
  return { clientIp, userAgent, provider };
}

/**
 * Reads the gateway-captured OAuth context linked by GoTrue's
 * after-user-created hook. The profile trigger can race the hook, so poll a
 * few times inside a bounded budget. A delayed context does not hold the
 * notification open past the budget; it is still cleared after delivery.
 */
export async function fetchOAuthSignupContext(
  context: Pick<NotificationContext, "supabase">,
  userId: string | undefined,
  options: {
    attempts?: number;
    intervalMs?: number;
    budgetMs?: number;
    rpcTimeoutMs?: number;
  } = {},
): Promise<OAuthSignupContext | null> {
  if (!userId) return null;
  if (typeof context.supabase?.rpc !== "function") return null;
  const attempts = Math.max(
    1,
    Math.min(Math.floor(options.attempts ?? OAUTH_CONTEXT_POLL_ATTEMPTS), 10),
  );
  const intervalMs = Math.max(0, options.intervalMs ?? OAUTH_CONTEXT_POLL_INTERVAL_MS);
  const budgetMs = Math.max(50, options.budgetMs ?? OAUTH_CONTEXT_BUDGET_MS);
  const rpcTimeoutMs = Math.max(
    25,
    options.rpcTimeoutMs ?? OAUTH_CONTEXT_RPC_TIMEOUT_MS,
  );
  const deadline = Date.now() + budgetMs;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      const { data, error } = await withTimeout(
        context.supabase.rpc("get_oauth_signup_context", {
          p_user_id: userId,
        }),
        Math.min(rpcTimeoutMs, remaining),
      );
      if (!error) {
        const parsed = parseOAuthSignupContext(data);
        if (parsed) return parsed;
      }
    } catch {
      // The hook may not have committed yet; keep polling until the budget.
    }
    if (attempt + 1 >= attempts) break;
    const wait = Math.min(intervalMs, deadline - Date.now());
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return null;
}

/**
 * Folds the gateway-captured OAuth context into an in-memory metadata copy for
 * rendering only. The auth record itself never receives these raw values.
 */
export function mergeOAuthSignupContext(
  metadata: RegistrationMetadata,
  oauthContext: OAuthSignupContext,
): RegistrationMetadata {
  const client = { ...objectValue(metadata.signup_client) };
  let changed = false;
  let capturedDevice = false;
  const userAgent = oauthContext.userAgent
    ?.slice(0, MAX_USER_AGENT_LENGTH) ?? null;
  if (!stringValue(client.user_agent) && userAgent) {
    client.user_agent = userAgent;
    changed = true;
    capturedDevice = true;
  }
  if (!stringValue(client.ip) && oauthContext.clientIp) {
    client.ip = oauthContext.clientIp;
    changed = true;
    capturedDevice = true;
  }
  if (!stringValue(client.gateway_ip) && oauthContext.clientIp) {
    client.gateway_ip = oauthContext.clientIp;
    changed = true;
  }
  if (capturedDevice && !stringValue(client.source)) {
    client.source = "gateway";
    changed = true;
  }
  return changed ? { ...metadata, signup_client: client } : metadata;
}

/** Best effort: removes the raw captured context after notification delivery. */
export async function clearOAuthSignupContext(
  context: Pick<NotificationContext, "supabase">,
  userId: string | undefined,
): Promise<void> {
  if (!userId || typeof context.supabase?.rpc !== "function") return;
  try {
    await withTimeout(
      context.supabase.rpc("clear_oauth_signup_context", {
        p_user_id: userId,
      }),
      ADMIN_CALL_TIMEOUT_MS,
    );
  } catch {
    // The notification was already delivered; clearing is best effort.
  }
}

/**
 * Removes the raw request `ip` and user agent from `signup_client` and clears
 * `signup_location` in auth metadata after the admin message has been sent.
 * The message carries the raw User-Agent and resolved location by requirement
 * (the raw IP is never rendered); auth metadata is carried in the user's
 * access token on every request, so keeping the raw request fields or precise
 * signup coordinates there would outlive their purpose. Kong's separately
 * stamped `gateway_ip` stays because the auth.users signup velocity trigger
 * and the deploy probe's cleanup read it. Best effort: a failed scrub must
 * not affect the delivered notification.
 */
export async function scrubRegistrationSecrets(
  context: Pick<NotificationContext, "supabase">,
  userId: string | undefined,
  metadata: RegistrationMetadata,
): Promise<void> {
  if (!userId) return;
  const client = objectValue(metadata.signup_client);
  const hasRawRequestData = "ip" in client || "user_agent" in client;
  const hasSignupLocation = Object.prototype.hasOwnProperty.call(
    metadata,
    "signup_location",
  );
  if (!hasRawRequestData && !hasSignupLocation) return;

  const admin = context.supabase?.auth?.admin;
  if (!admin?.updateUserById) return;

  const scrubbedClient = { ...client };
  delete scrubbedClient.ip;
  delete scrubbedClient.user_agent;
  const updates: Record<string, unknown> = {};
  if (hasRawRequestData) updates.signup_client = scrubbedClient;
  // GoTrue merges user_metadata at the top level and deletes a key when its
  // value is null, so sending only these keys leaves every other metadata key
  // (name, date_of_birth, ...) untouched. Re-sending the whole fetched
  // snapshot could clobber a concurrent update.
  if (hasSignupLocation) updates.signup_location = null;

  try {
    await withTimeout(
      admin.updateUserById(userId, { user_metadata: updates }),
      ADMIN_CALL_TIMEOUT_MS,
    );
  } catch {
    // The notification was already delivered; scrubbing is best effort.
  }
}

/** Resolves all enrichment in one place so the handler stays a reader. */
export async function collectRegistrationEnrichment(
  record: NewUserWebhookRecord,
  metadata: RegistrationMetadata,
  requestId: string,
): Promise<RegistrationEnrichment> {
  return {
    fullName: resolveRegistrationName(record, metadata),
    device: resolveRegistrationDevice(record, metadata),
    location: await resolveRegistrationLocation(metadata, { requestId }),
  };
}
