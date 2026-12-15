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
 *     "source": "ip_geolocation",
 *     "captured_at": "2026-07-24T08:30:00.000Z"
 *   }
 * }
 * ```
 *
 * The Kong gateway fills missing `signup_client` fields from the signup
 * request, including for native clients that send a model but no user agent
 * or IP. It marks a captured device with `"source": "gateway"`; the notifier
 * labels that device as inferred. The gateway captures the raw request user
 * agent and nearest proxy IP; the notifier parses the agent into browser or
 * client, OS and device type, renders the raw agent and the structured
 * location (city, region, country, coordinates, source) in the admin message,
 * and removes the raw agent and `ip` from `signup_client` in auth metadata
 * after sending (Kong's `gateway_ip` stays for the signup velocity trigger).
 * The raw IP is never rendered.
 *
 * `signup_location` is optional client metadata. No location is invented when
 * neither a stored location nor an IP is available.
 *
 * @module api-v1-notifications/lib/registration
 */

import type { NewUserWebhookRecord, NotificationContext } from "./types.ts";
import { getLocationFromIP } from "../../api-v1-geocoding/lib/geocoding.ts";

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

/** Trim only the ends: the notification shows the raw User-Agent string. */
function rawStringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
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
  if (!model || /^wv$/i.test(model)) return null;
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
  const appLabel = parsed?.app ? (appVersion ? `FoodShare ${appVersion}` : parsed.app) : null;
  const os = (parsed?.os ?? platformOs(platform))?.slice(0, MAX_OS_LENGTH) ??
    null;
  let deviceType: RegistrationDeviceType = parsed?.deviceType ?? "Unknown";
  const metadataType = deviceTypeFromMetadata(platform, model);
  if (deviceType === "Unknown") {
    deviceType = metadataType;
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

  if (
    latitude === null && longitude === null && !city && !region && !country &&
    !countryCode
  ) {
    return null;
  }

  return { latitude, longitude, city, region, country, countryCode, source };
}

function extractSignupIp(metadata: RegistrationMetadata): string | null {
  const client = objectValue(metadata.signup_client);
  return stringValue(client.ip);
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
  if (safeCountry && safeCountry !== safeRegion) parts.push(safeCountry);
  else if (!safeCountry && safeCode) parts.push(safeCode.toUpperCase());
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

function validCoordinates(
  latitude: number | null,
  longitude: number | null,
): RegistrationCoordinates | null {
  if (latitude === null || longitude === null) return null;
  if (
    !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    latitude < -90 || latitude > 90 ||
    longitude < -180 || longitude > 180
  ) {
    return null;
  }
  return {
    latitude: Number(latitude.toFixed(2)),
    longitude: Number(longitude.toFixed(2)),
  };
}

function formatCoordinates(coordinates: RegistrationCoordinates): string {
  return `${coordinates.latitude.toFixed(2)}, ${coordinates.longitude.toFixed(2)}`;
}

function buildRegistrationLocation(
  input: LocationInput,
  locationSource: RegistrationLocation["source"],
  sourceDetail: string | null,
): RegistrationLocation | null {
  const city = input.city?.slice(0, MAX_REGION_PART) ?? null;
  const region = input.region?.slice(0, MAX_REGION_PART) ?? null;
  const country = input.country?.slice(0, MAX_REGION_PART) ?? null;
  const countryCode = input.countryCode?.slice(0, 8).toUpperCase() ?? null;
  const coordinates = validCoordinates(input.latitude, input.longitude);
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
    };
  }
  if (coordinates) {
    return {
      label: formatCoordinates(coordinates),
      kind: "coordinates",
      source: locationSource,
      city,
      region,
      country,
      countryCode,
      coordinates,
      sourceDetail,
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
    );
  } catch {
    return null;
  }
}

/**
 * Approximate signup location.
 *
 * Web signups send the browser IP; native signups get the request IP from
 * the Kong gateway. A stored `signup_location` is used when no IP lookup is
 * possible. Coordinates are rounded to ~1 km so the notification never
 * implies street-level accuracy it does not have. The lookup is bounded and
 * attempted at most once so a slow or failing provider cannot hold the
 * notification open, or turn one registration into two lookups.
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
  const formatted = stored
    ? buildRegistrationLocation(stored, "signup_metadata", stored.source)
    : null;
  const web = platform === "web";

  // The browser IP is the closest signal for a web signup, so try it before
  // a stored region. A failed web lookup must not run a second time below.
  if (ipAddress && web) {
    const lookedUp = await lookupRegistrationLocation(ipAddress, options);
    if (lookedUp) return lookedUp;
  }

  if (formatted) {
    return formatted;
  }

  if (ipAddress && !web) return await lookupRegistrationLocation(ipAddress, options);
  return null;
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

/**
 * Reads the auth user's metadata with the service-role client that already
 * backs the notification function. Failures are non-fatal: the notification
 * still goes out with whatever the profile row contains.
 */
export async function fetchRegistrationMetadata(
  context: Pick<NotificationContext, "supabase">,
  userId: string | undefined,
): Promise<RegistrationMetadata> {
  if (!userId) return {};
  try {
    const admin = context.supabase?.auth?.admin;
    if (!admin?.getUserById) return {};
    const { data, error } = await withTimeout(
      admin.getUserById(userId),
      ADMIN_CALL_TIMEOUT_MS,
    );
    if (error || !data?.user?.user_metadata) return {};
    return { ...data.user.user_metadata };
  } catch {
    return {};
  }
}

/**
 * Removes the raw request `ip` and user agent from `signup_client` in auth
 * metadata after the admin message has been sent. The message carries the raw
 * User-Agent by requirement (the raw IP is never rendered); auth metadata is
 * carried in the user's access token on every request, so keeping the raw
 * request fields there would outlive their purpose. Kong's separately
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
  if (!stringValue(client.ip) && !stringValue(client.user_agent)) return;

  const admin = context.supabase?.auth?.admin;
  if (!admin?.updateUserById) return;

  const scrubbedClient = { ...client };
  delete scrubbedClient.ip;
  delete scrubbedClient.user_agent;

  try {
    // GoTrue merges user_metadata at the top level, so sending only the
    // scrubbed signup_client replaces that object and leaves every other
    // metadata key (name, signup_location, ...) untouched. Re-sending the
    // whole fetched snapshot could clobber a concurrent update.
    await withTimeout(
      admin.updateUserById(userId, {
        user_metadata: { signup_client: scrubbedClient },
      }),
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
