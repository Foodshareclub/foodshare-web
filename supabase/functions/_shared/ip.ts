/**
 * Strict IP literal parsing and non-public range classification.
 *
 * Request headers and auth metadata are untrusted input. These helpers accept
 * only well-formed IPv4/IPv6 literals (no hostnames, ports, zones, brackets or
 * leading-zero IPv4 octets) and reject private, loopback, link-local,
 * carrier-grade NAT, multicast, documentation and other special-use ranges
 * before they can reach an outbound geolocation provider.
 */

export type IPv4Octets = [number, number, number, number];

const IPV4_PART = /^(?:0|[1-9]\d{0,2})$/;
const IPV6_GROUP = /^[0-9a-fA-F]{1,4}$/;

/** Parse a dotted-quad IPv4 literal, or return null when it is malformed. */
export function parseIPv4(value: string): IPv4Octets | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!IPV4_PART.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    octets.push(octet);
  }
  return octets as IPv4Octets;
}

/**
 * Parse an IPv6 literal into eight 16-bit groups, or return null when it is
 * malformed. Supports `::` compression and a trailing dotted-quad IPv4 form
 * such as `::ffff:192.0.2.1`.
 */
export function parseIPv6(value: string): number[] | null {
  if (!value || value.length > 45) return null;

  let normalized = value;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon === -1) return null;
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const ipv4 = parseIPv4(tail);
    if (!ipv4) return null;
    const high = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const low = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  if (!/^[0-9a-fA-F:]+$/.test(normalized)) return null;
  if (normalized.includes(":::")) return null;

  const compression = normalized.indexOf("::");
  if (
    compression !== -1 &&
    normalized.indexOf("::", compression + 2) !== -1
  ) {
    return null;
  }

  const parseGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const token of part.split(":")) {
      if (!IPV6_GROUP.test(token)) return null;
      groups.push(parseInt(token, 16));
    }
    return groups;
  };

  if (compression === -1) {
    const groups = parseGroups(normalized);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(normalized.slice(0, compression));
  const right = parseGroups(normalized.slice(compression + 2));
  if (!left || !right) return null;
  const zeroGroups = 8 - left.length - right.length;
  // `::` must stand for at least one zero group.
  if (zeroGroups < 1) return null;
  return [...left, ...Array.from({ length: zeroGroups }, () => 0), ...right];
}

/** True only for a well-formed IPv4 or IPv6 literal. */
export function isValidIpLiteral(value: string): boolean {
  return parseIPv4(value) !== null || parseIPv6(value) !== null;
}

function isPublicIPv4(octets: IPv4Octets): boolean {
  const [a, b, c] = octets;
  if (a === 0) return false; // 0.0.0.0/8 "this network"
  if (a === 10) return false; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 IETF
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 docs
  if (a === 192 && b === 31 && c === 196) return false; // 192.31.196.0/24 AS112
  if (a === 192 && b === 52 && c === 193) return false; // 192.52.193.0/24 AMT
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24 6to4
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 private
  if (a === 192 && b === 175 && c === 48) return false; // 192.175.48.0/24 AS112
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 docs
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 docs
  if (a >= 224) return false; // multicast, reserved and broadcast
  return true;
}

function isPublicIPv6(groups: number[]): boolean {
  // Unspecified (::) and loopback (::1).
  if (
    groups[0] === 0 && groups[1] === 0 && groups[2] === 0 &&
    groups[3] === 0 && groups[4] === 0 && groups[5] === 0 &&
    groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)
  ) {
    return false;
  }

  // IPv4-mapped (::ffff:0:0/96), deprecated IPv4-compatible (::/96) and
  // NAT64 (64:ff9b::/96) addresses inherit their embedded IPv4's class.
  const embeddedIpv4 = (): IPv4Octets => [
    (groups[6] >> 8) & 0xff,
    groups[6] & 0xff,
    (groups[7] >> 8) & 0xff,
    groups[7] & 0xff,
  ];
  if (
    groups[0] === 0 && groups[1] === 0 && groups[2] === 0 &&
    groups[3] === 0 && groups[4] === 0 &&
    (groups[5] === 0xffff || groups[5] === 0)
  ) {
    return isPublicIPv4(embeddedIpv4());
  }
  if (
    groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 &&
    groups[3] === 0 && groups[4] === 0 && groups[5] === 0
  ) {
    return isPublicIPv4(embeddedIpv4());
  }

  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return false; // 100::/64 discard-only
  }
  if (groups[0] === 0x2001 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return false; // 2001::/32 Teredo
  }
  if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0) {
    return false; // 2001:2::/48 benchmarking
  }
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false; // docs
  if ((groups[0] & 0xfff0) === 0x3ff0 && (groups[1] & 0xf000) === 0) {
    return false; // 3fff::/20 docs
  }
  if ((groups[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 ULA
  if ((groups[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((groups[0] & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local
  if ((groups[0] & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  return true;
}

export type IpClassification = "missing" | "invalid" | "non_public" | "public";

/** Classify a candidate IP literal for logging and lookup gating. */
export function classifyIp(value: string): IpClassification {
  if (!value) return "missing";
  const ipv4 = parseIPv4(value);
  if (ipv4) return isPublicIPv4(ipv4) ? "public" : "non_public";
  const ipv6 = parseIPv6(value);
  if (ipv6) return isPublicIPv6(ipv6) ? "public" : "non_public";
  return "invalid";
}

/**
 * True when the value is a well-formed, globally routable IP literal. Invalid,
 * missing and non-public addresses return false so callers skip external
 * lookups and keep personal data local.
 */
export function isPublicIp(value: string): boolean {
  return classifyIp(value) === "public";
}
