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
  // SSRF-safe: resolve + validate before fetching
  const validation = await resolveAndValidateUrl(websiteUrl, { allowHttp: true });
  if (!validation.valid) {
    logger.info("a1Scrape: URL rejected", {
      url: websiteUrl.slice(0, 80),
      reason: validation.reason,
    });
    return [];
  }
  // Fail-closed: if no validated IP, refuse — never fall back to the unpinned URL
  // (that would re-resolve the hostname and reopen the rebind window).
  if (!validation.resolvedIps || validation.resolvedIps.length === 0) {
    logger.info("a1Scrape: no validated IP, fail-closed");
    return [];
  }

  // Resolve-pinned fetch: ORIGINAL url (SNI/cert + Host use the real hostname),
  // DNS pinned to the validated IP. redirect:error, no cert disabling.
  let html: string | null;
  try {
    html = await (deps?.fetchHtml ?? fetchOwnSiteHtml)(websiteUrl, validation.resolvedIps[0]);
  } catch (err) {
    logger.info("a1Scrape: fetch error", { error: String(err).slice(0, 80) });
    return [];
  }
  if (html === null) {
    logger.info("a1Scrape: fetch failed");
    return [];
  }

  if (html.length > 2_000_000) {
    // Cap: don't process giant pages
    html = html.slice(0, 2_000_000);
  }

  // Extract image URLs: og:image, twitter:image, <img> tags
  const imageUrls: string[] = [];

  // og:image (highest priority — the site's own chosen image)
  const ogMatch = html.match(/property=["']og:image["']\s+content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["']\s+property=["']og:image["']/i);
  if (ogMatch) imageUrls.push(ogMatch[1]);

  // twitter:image
  const twMatch = html.match(/name=["']twitter:image["']\s+content=["']([^"']+)["']/i);
  if (twMatch) imageUrls.push(twMatch[1]);

  // <img> tags
  const imgRegex = /<img[^>]+src=["']([^"']+)["']/gi;
  let imgMatch;
  while ((imgMatch = imgRegex.exec(html)) !== null) {
    imageUrls.push(imgMatch[1]);
  }

  // Resolve relative URLs against the website origin
  const origin = new URL(websiteUrl).origin;
  const ownDomain = new URL(websiteUrl).hostname;

  const candidates: ImageCandidate[] = [];
  for (const raw of imageUrls) {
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
    let resolvedHost: string;
    try {
      resolvedHost = new URL(resolved).hostname;
    } catch {
      continue;
    }
    // PROVENANCE: a1 = own domain only. www/ non-www variants of the same
    // host are the same presence — the site's own og:image must not be
    // excluded by a label difference.
    const normHost = (h: string) => h.replace(/^www\./, "").toLowerCase();
    if (normHost(resolvedHost) !== normHost(ownDomain)) continue;
    // Skip obvious non-photos (logos, icons, avatars)
    if (/logo|icon|avatar|sprite|banner|flag|badge/i.test(resolved)) continue;
    candidates.push({ url: resolved, source: "a1-own-domain" });
    if (candidates.length >= 5) break; // cap
  }

  logger.info("a1Scrape complete", { domain: ownDomain, found: candidates.length });
  return candidates;
}
