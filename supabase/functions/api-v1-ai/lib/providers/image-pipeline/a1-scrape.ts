/**
 * a1Scrape — own-presence website scrape (PRIMARY tier, no external source),
 * with its SSRF-gated production HTML fetch (extracted from
 * image-pipeline.ts; behavior-preserving).
 */

import { logger } from "../../../../_shared/logger.ts";
import { fetchPinned, resolveAndValidateUrl } from "../../../../_shared/url-validation.ts";
import { type ImageCandidate } from "./types.ts";

// =============================================================================
// a1 Scrape — own-presence website scrape (PRIMARY tier, no external source)
// =============================================================================

/** The SSRF-gated own-site HTML fetch (production default). Returns null on
 *  a non-200. The caller has already validated the URL + resolved IPs. */
async function fetchOwnSiteHtml(
  websiteUrl: string,
  validatedIp: string,
): Promise<string | null> {
  const resp = await fetchPinned(websiteUrl, validatedIp, {
    timeout: 15_000,
    headers: {
      "User-Agent": "FoodShare/1.0 (image-enrichment; +https://foodshare.club)",
      "Accept": "text/html",
    },
  });
  if (!resp.ok) return null;
  return await resp.text();
}

/**
 * Scrape the listing's own website for images. This is the a1 tier:
 * it only uses images from the listing's own domain (provenance: own-presence).
 *
 * Routes through resolveAndValidateUrl (SSRF-safe). No external search.
 *
 * @returns candidate image URLs from the own domain, or empty array.
 */
export async function a1Scrape(
  websiteUrl: string,
  deps: { fetchHtml?: (url: string, validatedIp: string) => Promise<string | null> } = {},
): Promise<ImageCandidate[]> {
  // The pinned fetch rejects 3xx, so a www→apex or http→https canonical
  // redirect would otherwise yield no HTML at all. Retry only the
  // scheme/www-equivalent variants of the SAME host — each attempt goes
  // through the same resolveAndValidateUrl + pinned fetch, so no new
  // SSRF surface opens; a redirect to a different host is never followed.
  let html: string | null = null;
  let effectiveUrl = websiteUrl;
  for (const attempt of fetchVariants(websiteUrl)) {
    const validation = await resolveAndValidateUrl(attempt, { allowHttp: true });
    if (!validation.valid) {
      logger.info("a1Scrape: URL rejected", {
        url: attempt.slice(0, 80),
        reason: validation.reason,
      });
      continue;
    }
    // Fail-closed: if no validated IP, refuse — never fall back to the unpinned URL
    // (that would re-resolve the hostname and reopen the rebind window).
    if (!validation.resolvedIps || validation.resolvedIps.length === 0) {
      logger.info("a1Scrape: no validated IP, fail-closed");
      continue;
    }
    try {
      html = await (deps?.fetchHtml ?? fetchOwnSiteHtml)(attempt, validation.resolvedIps[0]);
    } catch (err) {
      logger.info("a1Scrape: fetch error", { error: String(err).slice(0, 80) });
      html = null;
    }
    if (html !== null) {
      effectiveUrl = attempt;
      break;
    }
  }
  if (html === null) {
    logger.info("a1Scrape: fetch failed");
    return [];
  }

  if (html.length > 2_000_000) {
    // Cap: don't process giant pages
    html = html.slice(0, 2_000_000);
  }

  // Extract image URLs: og/twitter meta (highest priority — the site's own
  // chosen image), then <img> / <source> tags and srcset entries.
  // Meta-extracted URLs carry ownPageMeta: the listing's own page selected
  // them, which is provenance evidence even when CDN-hosted.
  const extracted: { raw: string; meta: boolean }[] = [];
  const metaMatch = (attr: string, key: string): string | undefined => {
    const m = html.match(
      new RegExp(`${attr}=["']${key}["']\\s+content=["']([^"']+)["']`, "i"),
    ) ??
      html.match(
        new RegExp(`content=["']([^"']+)["']\\s+${attr}=["']${key}["']`, "i"),
      );
    return m?.[1];
  };
  for (
    const key of ["og:image", "og:image:secure_url", "twitter:image", "twitter:image:src"]
  ) {
    const value = metaMatch(key.startsWith("twitter") ? "name" : "property", key);
    if (value) extracted.push({ raw: value, meta: true });
  }
  const tagRegex = /<(?:img|source)\b[^>]*>/gi;
  let tagMatch;
  while ((tagMatch = tagRegex.exec(html)) !== null) {
    const tag = tagMatch[0];
    const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    if (src) extracted.push({ raw: src, meta: false });
    const srcset = tag.match(/\bsrcset=["']([^"']+)["']/i)?.[1];
    const first = srcset?.split(",")[0]?.trim().split(/\s+/)[0];
    if (first) extracted.push({ raw: first, meta: false });
  }

  // Resolve relative URLs against the fetched page's origin.
  const origin = new URL(effectiveUrl).origin;
  const ownDomain = new URL(effectiveUrl).hostname;

  const candidates: ImageCandidate[] = [];
  const seen = new Set<string>();
  for (const { raw, meta } of extracted) {
    if (!raw) continue;
    // Skip data URIs, non-image protocols
    if (raw.startsWith("data:") || raw.startsWith("blob:") || raw.startsWith("javascript:")) {
      continue;
    }
    // Resolve relative URLs
    let resolved: string;
    try {
      resolved = new URL(raw, origin).toString();
    } catch {
      continue;
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    let resolvedUrl: URL;
    try {
      resolvedUrl = new URL(resolved);
    } catch {
      continue;
    }
    if (!isOwnPresenceUrl(resolvedUrl, ownDomain)) continue;
    // Skip obvious non-photos (logos, icons, avatars, store badges, ...)
    if (
      /logo|icon|avatar|sprite|banner|flag|badge|favicon|marker|app-store|google-play|apple-store/i
        .test(resolved)
    ) {
      continue;
    }
    if (/\.(svg|ico)(?=$|[?#])/i.test(resolvedUrl.pathname)) continue;
    candidates.push({
      url: resolved,
      source: "a1-own-domain",
      ...(meta ? { ownPageMeta: true } : {}),
    });
    if (candidates.length >= 5) break; // cap
  }

  logger.info("a1Scrape complete", { domain: ownDomain, found: candidates.length });
  return candidates;
}

/** Scheme/www-equivalent fetch attempts for one listing URL, deduped. */
function fetchVariants(websiteUrl: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(websiteUrl);
  } catch {
    return [websiteUrl];
  }
  const variants: string[] = [];
  const add = (u: URL): void => {
    const s = u.toString();
    if (!variants.includes(s)) variants.push(s);
  };
  add(parsed);
  if (parsed.protocol === "http:") {
    const https = new URL(parsed.toString());
    https.protocol = "https:";
    add(https);
  }
  const toggled = new URL(parsed.toString());
  if (toggled.hostname.startsWith("www.")) {
    toggled.hostname = toggled.hostname.slice(4);
  } else if (!/^\d+\.\d+\.\d+\.\d+$/.test(toggled.hostname) && !toggled.hostname.includes(":")) {
    toggled.hostname = `www.${toggled.hostname}`;
  }
  add(toggled);
  if (parsed.protocol === "http:") {
    const httpsToggled = new URL(toggled.toString());
    httpsToggled.protocol = "https:";
    add(httpsToggled);
  }
  return variants;
}

const normHost = (h: string): string => h.replace(/^www\./, "").toLowerCase();

/**
 * Own-presence host rule. The listing's own domain (or a subdomain of it)
 * always counts. Two CDN forms count only when they are anchored to this
 * listing: Jetpack Photon (`i\d+.wp.com/<own-host>/…`, the path names the
 * origin site) and the social CDNs (`*.fbcdn.net` / `*.cdninstagram.com`)
 * when the listing's own presence IS facebook.com / instagram.com. Any
 * other off-domain host is rejected, as before.
 */
function isOwnPresenceUrl(resolvedUrl: URL, ownDomain: string): boolean {
  const host = resolvedUrl.hostname.toLowerCase();
  const own = normHost(ownDomain);
  if (normHost(host) === own || host.endsWith(`.${own}`)) return true;
  if (/^i\d+\.wp\.com$/.test(host)) {
    let firstSegment = "";
    try {
      firstSegment = decodeURIComponent(resolvedUrl.pathname.split("/")[1] ?? "").toLowerCase();
    } catch {
      return false;
    }
    return normHost(firstSegment) === own;
  }
  if (host.endsWith(".fbcdn.net") || host.endsWith(".cdninstagram.com")) {
    return own === "facebook.com" || own === "instagram.com";
  }
  return false;
}
