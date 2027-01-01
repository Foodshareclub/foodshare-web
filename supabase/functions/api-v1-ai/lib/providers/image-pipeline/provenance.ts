/**
 * Provenance — is this candidate tied to THIS specific listing? Domain,
 * company, presence-URL, maps/social-signage and EXIF-GPS tie signals
 * (extracted from image-pipeline.ts; behavior-preserving).
 */

import ExifReader from "exifreader";
import { Buffer } from "node:buffer";
import { type ImageVerifyInput, type ProvenanceBasis, type ProvenanceVerdict } from "./types.ts";

// Maps/social hosts: a photo hosted there only ties to the listing when the
// image's own signage matches the listing name (the vision model's call).
const MAPS_SOCIAL_DOMAINS = [
  "facebook.com",
  "instagram.com",
  "x.com",
  "twitter.com",
  "tiktok.com",
  "maps.google.com",
  "google.com",
  "yelp.com",
  "foursquare.com",
  "waze.com",
];

// Geotag signal: EXIF GPS within this radius of the listing coordinates ties
// the photo to the location. Absence of EXIF is not a negative.
const EXIF_GPS_TIE_RADIUS_M = 150;

// =============================================================================
// Provenance — is this candidate tied to THIS specific listing?
// =============================================================================

function parseUrlOrNull(raw: string | undefined | null): URL | null {
  if (!raw) return null;
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
}

/** Extract a registrable-ish hostname from a URL, bare domain, or null. */
export function domainOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const host = new URL(candidate).hostname.toLowerCase().replace(/^www\./, "");
    // A bare word without a dot is a company name, not a domain.
    if (!host.includes(".") && !/^[0-9a-f:]+$/.test(host)) return null;
    return host;
  } catch {
    return null;
  }
}

function hostTiesTo(host: string, referenceDomain: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  const r = referenceDomain.toLowerCase().replace(/^www\./, "");
  return h === r || h.endsWith(`.${r}`);
}

function companyNameTies(host: string, name: string): boolean {
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const domain = normalize(host);
  const n = normalize(name);
  // Minimum length keeps short common words ("Green") from tying unrelated
  // domains; the vision gate still ANDs on top.
  return n.length >= 6 && domain.includes(n);
}

function presenceUrlTies(sourceUrl: URL, presenceRaw: string): boolean {
  const presence = parseUrlOrNull(presenceRaw);
  if (!presence) return false;
  const pHost = presence.hostname.toLowerCase().replace(/^www\./, "");
  const sHost = sourceUrl.hostname.toLowerCase().replace(/^www\./, "");
  const sameHost = sHost === pHost || sHost.endsWith(`.${pHost}`) ||
    pHost.endsWith(`.${sHost}`);
  if (!sameHost) return false;
  // When the presence URL carries a page path, the source must be on that
  // page (or under it) — any photo from the same social network would
  // otherwise tie by host alone.
  const pPath = presence.pathname.replace(/\/+$/, "");
  if (!pPath || pPath === "/") return true;
  const sPath = sourceUrl.pathname.replace(/\/+$/, "");
  return sPath === pPath || sPath.startsWith(`${pPath}/`);
}

function domainTie(
  sourceDomain: string,
  reference: string | undefined,
  basis: ProvenanceBasis,
): ProvenanceVerdict | null {
  if (!reference?.trim()) return null;
  const refDomain = domainOf(reference.trim());
  if (refDomain) {
    if (hostTiesTo(sourceDomain, refDomain)) {
      return { tie: true, basis, source_domain: sourceDomain };
    }
    return null;
  }
  if (basis === "host_company" && companyNameTies(sourceDomain, reference.trim())) {
    return { tie: true, basis, source_domain: sourceDomain };
  }
  return null;
}

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371008.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** EXIF GPS coordinates from the fetched bytes, or null when absent. */
export function exifGpsCoordinates(
  bytes: Uint8Array,
): { lat: number; lng: number } | null {
  try {
    // exifreader 4.x: load() returns the tags object directly (no { tags }),
    // and its bundled DataView polyfill requires a node Buffer — a plain
    // Uint8Array throws inside load(). Tag names are 4.x style ("GPSLatitude").
    const tags = ExifReader.load(Buffer.from(bytes)) as Record<
      string,
      { value?: unknown }
    >;
    const lat = toDecimalGps(tags.GPSLatitude?.value, tags.GPSLatitudeRef?.value);
    const lng = toDecimalGps(tags.GPSLongitude?.value, tags.GPSLongitudeRef?.value);
    if (lat === null || lng === null) return null;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
  } catch {
    // Missing or unreadable EXIF is not a negative signal.
    return null;
  }
}

function rationalToNumber(v: unknown): number {
  if (typeof v === "number") return v;
  if (Array.isArray(v)) {
    // exifreader 4.x RATIONAL: [num, den]
    const [num, den] = v as [unknown, unknown];
    if (typeof num !== "number" || typeof den !== "number") {
      throw new Error("not a rational");
    }
    if (!den) throw new Error("zero denominator");
    return num / den;
  }
  if (v && typeof v === "object") {
    const obj = v as { value?: unknown; num?: unknown; den?: unknown };
    if (Array.isArray(obj.value)) {
      const [num, den] = obj.value as [number, number];
      if (!den) throw new Error("zero denominator");
      return num / den;
    }
    if (typeof obj.num === "number" && typeof obj.den === "number") {
      if (!obj.den) throw new Error("zero denominator");
      return obj.num / obj.den;
    }
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function toDecimalGps(value: unknown, ref: unknown): number | null {
  if (value == null) return null;
  const arr = Array.isArray(value) ? value : [value];
  if (arr.length < 3) return null;
  let deg: number;
  let min: number;
  let sec: number;
  try {
    deg = rationalToNumber(arr[0]);
    min = rationalToNumber(arr[1]);
    sec = rationalToNumber(arr[2]);
  } catch {
    return null;
  }
  if (![deg, min, sec].every((n) => Number.isFinite(n))) return null;
  let decimal = deg + min / 60 + sec / 3600;
  const r = String(ref ?? "").toUpperCase();
  if (r.startsWith("S") || r.startsWith("W")) decimal = -decimal;
  return decimal;
}

export function evaluateProvenance(
  input: ImageVerifyInput,
  signageMatchesName: boolean,
  gps: { lat: number; lng: number } | null,
): ProvenanceVerdict {
  const sourceUrl = parseUrlOrNull(input.source_url);
  const sourceDomain = sourceUrl
    ? sourceUrl.hostname.toLowerCase().replace(/^www\./, "")
    : domainOf(input.source_domain);

  const noTie: ProvenanceVerdict = {
    tie: false,
    basis: "none",
    source_domain: sourceDomain,
  };
  if (!sourceDomain) return exifGpsTie(input, gps, noTie);

  const tie = domainTie(sourceDomain, input.listing_website, "listing_website") ??
    domainTie(sourceDomain, input.host_company, "host_company");
  if (tie) return tie;

  // The listing's own page chose this image (a1 og:image / twitter:image).
  // CDN hosting does not break the tie: the scrape already restricted
  // extraction to the listing's own page (or its path-anchored proxies),
  // so re-deriving the tie from the CDN host would discard that evidence.
  // Checked after the domain ties so own-domain images keep their
  // original basis.
  if (input.own_page_meta) {
    return { tie: true, basis: "own_presence", source_domain: sourceDomain };
  }

  const presence = input.own_presence_urls
    ?.map((u) =>
      sourceUrl && presenceUrlTies(sourceUrl, u)
        ? { tie: true, basis: "own_presence" as const, source_domain: sourceDomain }
        : null
    )
    .find(Boolean);
  if (presence) return presence;

  if (
    MAPS_SOCIAL_DOMAINS.some((d) => hostTiesTo(sourceDomain, d)) &&
    signageMatchesName
  ) {
    return { tie: true, basis: "maps_social_signage", source_domain: sourceDomain };
  }

  return exifGpsTie(input, gps, noTie);
}

function exifGpsTie(
  input: ImageVerifyInput,
  gps: { lat: number; lng: number } | null,
  noTie: ProvenanceVerdict,
): ProvenanceVerdict {
  if (
    gps && input.listing_lat != null && input.listing_lng != null &&
    haversineMeters(gps.lat, gps.lng, input.listing_lat, input.listing_lng) <=
      EXIF_GPS_TIE_RADIUS_M
  ) {
    return { tie: true, basis: "exif_gps", source_domain: noTie.source_domain };
  }
  return noTie;
}
