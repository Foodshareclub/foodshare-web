/**
 * Signup client metadata.
 *
 * The admin "new registration" notification needs the device and an
 * approximate location. Auth metadata is the only place the notification can
 * read them from later, so the signup action captures the request's
 * user-agent and nearest proxy IP here.
 *
 * The raw IP and user agent stay in the user's own `user_metadata` only
 * until the registration notification is built. The notifier resolves them
 * to a device label and city/country, then removes the raw values.
 */

export interface SignupClientMetadata {
  platform: "web";
  user_agent: string | null;
  ip: string | null;
}

export interface HeaderSource {
  get(name: string): string | null | undefined;
}

const MAX_USER_AGENT = 400;

const IPV4 =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

function isValidIp(value: string): boolean {
  if (IPV4.test(value)) return true;
  return IPV6.test(value) && value.split(":").length >= 3;
}

function firstValidIp(
  values: Array<string | null | undefined>,
): string | null {
  for (const value of values) {
    const candidate = value?.trim();
    if (candidate && isValidIp(candidate)) return candidate;
  }
  return null;
}

/**
 * Nearest trusted proxy IP. `X-Forwarded-For` is a chain each proxy appends
 * to, so the last valid hop is the one closest to the app; the first entry is
 * caller-controlled.
 */
export function resolveClientIp(headers: HeaderSource): string | null {
  const direct = firstValidIp([
    headers.get("cf-connecting-ip"),
    headers.get("true-client-ip"),
    headers.get("x-real-ip"),
  ]);
  if (direct) return direct;

  const forwarded = headers.get("x-forwarded-for");
  if (!forwarded) return null;

  const hops = forwarded.split(",").map((hop) => hop.trim()).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    if (isValidIp(hops[i])) return hops[i];
  }
  return null;
}

function truncateUserAgent(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, MAX_USER_AGENT) : null;
}

export function buildSignupClientMetadata(
  headers: HeaderSource,
): SignupClientMetadata {
  return {
    platform: "web",
    user_agent: truncateUserAgent(headers.get("user-agent")),
    ip: resolveClientIp(headers),
  };
}
