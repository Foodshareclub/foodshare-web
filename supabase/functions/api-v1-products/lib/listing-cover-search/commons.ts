/** Wikimedia Commons candidate parsing and fetching. */

import { ServiceUnavailableError } from "../../../_shared/errors.ts";
import { AGENT } from "./constants.ts";
import type { ReferenceCandidate } from "./types.ts";

function plain(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1500)
    : "";
}
export function commonsCandidates(document: unknown): ReferenceCandidate[] {
  const pages = (document as { query?: { pages?: Record<string, unknown> } })
    ?.query?.pages;
  if (!pages || typeof pages !== "object") return [];
  const result: ReferenceCandidate[] = [];
  for (const value of Object.values(pages)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const page = value as {
      pageid?: number;
      title?: string;
      imageinfo?: {
        thumburl?: string;
        url?: string;
        mime?: string;
        width?: number;
        height?: number;
        extmetadata?: Record<string, { value?: unknown }>;
      }[];
    };
    const info = page.imageinfo?.[0];
    const metadata = info?.extmetadata;
    if (
      !info || !metadata || !Number.isSafeInteger(page.pageid) ||
      (page.pageid ?? 0) <= 0 ||
      typeof page.title !== "string" || !page.title
    ) continue;
    const license = plain(metadata.LicenseShortName?.value);
    // Initial policy uses public-domain/CC0 only. Other licenses require the
    // corresponding client attribution contract before they may be enabled.
    if (license !== "CC0" && license !== "Public domain") continue;
    if (String(metadata.AttributionRequired?.value).toLowerCase() !== "false") {
      continue;
    }
    if (
      license === "Public domain" &&
      String(metadata.Copyrighted?.value).toLowerCase() !== "false"
    ) continue;
    if (
      !info.mime ||
      !["image/jpeg", "image/png", "image/webp"].includes(info.mime)
    ) continue;
    if ((info.width ?? 0) < 256 || (info.height ?? 0) < 256) continue;
    const imageUrl = info.thumburl || info.url;
    if (!imageUrl) continue;
    try {
      const url = new URL(imageUrl);
      if (
        url.protocol !== "https:" || url.username || url.password || url.port ||
        !["upload.wikimedia.org", "thumb.wikimedia.org"].includes(url.hostname)
      ) continue;
    } catch {
      continue;
    }
    result.push({
      pageId: page.pageid!,
      title: page.title,
      caption: plain(metadata.ImageDescription?.value),
      imageUrl,
      sourcePageUrl: `https://commons.wikimedia.org/?curid=${page.pageid}`,
      license,
      licenseUrl: license === "CC0"
        ? "https://creativecommons.org/publicdomain/zero/1.0/"
        : "https://creativecommons.org/publicdomain/mark/1.0/",
      artist: plain(metadata.Artist?.value),
    });
  }
  return result;
}
/** Insufficient listing context must not become an invented specific meal. */
export function neutralCategoryCandidates(
  candidates: ReferenceCandidate[],
  postType: string,
): ReferenceCandidate[] {
  const food = [
    "food",
    "wanted",
    "foodbank",
    "fridge",
    "vegan",
    "zerowaste",
    "volunteer",
    "organisation",
  ].includes(postType);
  // Neutral covers must show real supplies, not museum artifacts or depictions.
  const forbidden =
    /\b(?:sign|logo|truck|vehicle|township|advertisement|branded|banner|museum|sculptur\w*|paintings?|illustrations?|miniatures?|dioramas?|replicas?|toys?|cr[eè]che|nativity|still[ -]?life|tombs?|archaeolog\w*|antiquit\w*|excavat\w*|relics?)\b/i;
  const terms = postType === "fridge"
    ? /community.{0,30}(?:fridge|refrigerat)|(?:fridge|refrigerat).{0,30}community|food[ -]?pantry/i
    : food
    ? /fresh.{0,20}(?:produce|vegetable)|farm[ -]?produce|produce[ -]?section|grocer|food[ -]?basket|basket.{0,40}(?:food|grocer)|mixed.{0,30}(?:food|fruit|vegetable)|assorted.{0,30}(?:food|fruit|vegetable)|vegetable.{0,20}(?:mix|assortment|pile)/i
    : /household|community[ -]?sharing|donation|supplies/i;
  return candidates.filter((candidate) => {
    const text = candidate.title + " " + candidate.caption;
    // A bare "food basket" label also matches historical artifacts. Require
    // explicit supplies evidence instead of trusting the model's confidence.
    const suppliesEvidence = !food || postType === "fridge" ||
      /grocer|vegetables?|fruits?|produce|canned[ -]?food|bread|milk|dairy/i
        .test(text);
    return terms.test(text) && suppliesEvidence && !forbidden.test(text);
  });
}
export async function searchCommons(
  query: string,
  send: typeof fetch = fetch,
  signal?: AbortSignal,
  includePublicDomain = false,
): Promise<ReferenceCandidate[]> {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.search = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrnamespace: "6",
    gsrlimit: includePublicDomain ? "20" : "8",
    gsrsearch: query.slice(0, 120) + " filetype:bitmap" +
      (includePublicDomain ? "" : " incategory:CC-Zero"),
    prop: "imageinfo",
    iiprop: "url|mime|size|extmetadata",
    iiurlwidth: "1024",
    iiextmetadatafilter:
      "LicenseShortName|LicenseUrl|AttributionRequired|Copyrighted|Artist|ImageDescription",
    format: "json",
  }).toString();
  const response = await send(url, {
    headers: { "User-Agent": AGENT },
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ServiceUnavailableError(
      "Image search is temporarily unavailable",
      30_000,
    );
  }
  return commonsCandidates(await response.json());
}
