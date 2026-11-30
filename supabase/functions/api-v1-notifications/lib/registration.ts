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
 * `signup_location` is written by the Before User Created auth hook. When it
 * is absent (hook not configured, or the lookup failed) the raw signup IP is
 * geolocated once here, so the admin still sees an approximate place. No
 * location is invented when neither is available.
 *
 * @module api-v1-notifications/lib/registration
 */

import type { NewUserWebhookRecord, NotificationContext } from "./types.ts";
import { getLocationFromIP } from "../../api-v1-geocoding/lib/geocoding.ts";

export type RegistrationMetadata = Record<string, unknown>;

export interface UserAgentInfo {
  os: string | null;
  browser: string | null;
  app: string | null;
}

export interface RegistrationDevice {
  label: string;
}

export interface RegistrationLocation {
  label: string;
  kind: "region" | "coordinates";
  source: "signup_metadata" | "ip_lookup";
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
const MAX_USER_AGENT_LENGTH = 500;

function stringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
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

/**
 * Lightweight User-Agent parser. It only reports what the string actually
 * says — no inference from locale, and no external device database.
 */
export function parseUserAgent(userAgent: string): UserAgentInfo {
  const ua = userAgent.slice(0, MAX_USER_AGENT_LENGTH);

  let os: string | null = null;
  if (/iPhone|iPod/i.test(ua)) os = "iOS";
  else if (/iPad/i.test(ua)) os = "iPadOS";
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

  return { os, browser: app ? null : browser, app };
}

function normalizePlatform(platform: string | null): string | null {
  if (!platform) return null;
  const lower = platform.toLowerCase();
  if (lower === "web") return "Web";
  if (lower === "ios" || lower === "iphone") return "iOS";
  if (lower === "ipad" || lower === "ipados") return "iPadOS";
  if (lower === "android") return "Android";
  return platform.slice(0, 40);
}

function cleanVersion(version: string | null): string | null {
  if (!version) return null;
  const cleaned = version.trim().replace(/^v/i, "");
  return cleaned.length > 0 ? cleaned.slice(0, 20) : null;
}

/**
 * Human-readable device line from client metadata, with the Telegram bot as
 * an explicit source. Returns null when nothing was captured.
 */
export function resolveRegistrationDevice(
  record: NewUserWebhookRecord,
  metadata: RegistrationMetadata = {},
): RegistrationDevice | null {
  const telegramId = record.telegram_id;
  if (telegramId !== undefined && telegramId !== null && String(telegramId)) {
    return { label: "Telegram bot" };
  }

  const client = objectValue(metadata.signup_client);
  const userAgent = stringValue(client.user_agent);
  const platform = normalizePlatform(stringValue(client.platform));
  const appVersion = cleanVersion(stringValue(client.app_version));
  const model = stringValue(client.device_model);

  if (!userAgent && !platform && !model && !appVersion) return null;

  const parsed = userAgent ? parseUserAgent(userAgent) : null;
  const appLabel = parsed?.app ? (appVersion ? `FoodShare ${appVersion}` : parsed.app) : null;

  const parts: string[] = [];
  if (model) parts.push(model);
  else if (parsed?.os) parts.push(parsed.os);
  else if (platform) parts.push(platform);
  if (appLabel) parts.push(appLabel);
  else if (parsed?.browser) parts.push(parsed.browser);
  if (appVersion && !appLabel) parts.push(`v${appVersion}`);

  return {
    label: (parts.join(" · ") || "Unknown device").slice(0, MAX_LABEL_LENGTH),
  };
}

interface StoredSignupLocation {
  latitude: number | null;
  longitude: number | null;
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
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

  if (
    latitude === null && longitude === null && !city && !region && !country &&
    !countryCode
  ) {
    return null;
  }

  return { latitude, longitude, city, region, country, countryCode };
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

function formatStoredLocation(
  location: StoredSignupLocation,
): { label: string; kind: "region" | "coordinates" } | null {
  const region = formatRegion(
    location.city,
    location.region,
    location.country,
    location.countryCode,
  );
  if (region) return { label: region, kind: "region" };

  const latitude = location.latitude;
  const longitude = location.longitude;
  if (
    latitude !== null && longitude !== null &&
    latitude >= -90 && latitude <= 90 &&
    longitude >= -180 && longitude <= 180
  ) {
    return {
      label: `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`,
      kind: "coordinates",
    };
  }

  return null;
}

async function lookupRegistrationLocation(
  ipAddress: string,
  options: { lookup?: LocationLookup; requestId?: string },
): Promise<RegistrationLocation | null> {
  const lookup = options.lookup ?? getLocationFromIP;
  try {
    const geo = await lookup(ipAddress, options.requestId ?? "registration");
    if (!geo) return null;

    const region = formatRegion(
      geo.city ?? null,
      geo.region ?? null,
      geo.country ?? null,
      geo.countryCode ?? null,
    );
    if (region) {
      return { label: region, kind: "region", source: "ip_lookup" };
    }

    if (
      Number.isFinite(geo.latitude) && Number.isFinite(geo.longitude) &&
      geo.latitude >= -90 && geo.latitude <= 90 &&
      geo.longitude >= -180 && geo.longitude <= 180
    ) {
      return {
        label: `${geo.latitude.toFixed(2)}, ${geo.longitude.toFixed(2)}`,
        kind: "coordinates",
        source: "ip_lookup",
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Approximate signup location.
 *
 * Web signups run inside the Next server action, so the Before User Created
 * hook records the web server's IP, not the browser's. When the client was
 * able to send its own IP (`signup_client.platform === "web"`), that address
 * wins; otherwise the hook's already-resolved `signup_location` is preferred
 * and a raw IP lookup is the last resort. Coordinates are rounded to ~1 km so
 * the notification never implies street-level accuracy it does not have.
 */
export async function resolveRegistrationLocation(
  metadata: RegistrationMetadata,
  options: { lookup?: LocationLookup; requestId?: string } = {},
): Promise<RegistrationLocation | null> {
  const client = objectValue(metadata.signup_client);
  const ipAddress = extractSignupIp(metadata);
  const platform = stringValue(client.platform)?.toLowerCase() ?? null;
  const stored = extractSignupLocation(metadata);
  const formatted = stored ? formatStoredLocation(stored) : null;

  if (ipAddress && platform === "web") {
    const lookedUp = await lookupRegistrationLocation(ipAddress, options);
    if (lookedUp) return lookedUp;
  }

  if (formatted) {
    return { ...formatted, source: "signup_metadata" };
  }

  if (ipAddress) return await lookupRegistrationLocation(ipAddress, options);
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
 * Removes the raw IP and user agent after the notification has been built.
 * The notification only needs the derived device label and city/country, and
 * auth metadata is carried in the user's access token on every request, so
 * keeping the raw network identifiers there would outlive their purpose.
 * Best effort: a failed scrub must not affect the delivered notification.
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
