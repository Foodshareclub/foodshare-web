/**
 * Reference-cover provenance written by the backend (`posts.metadata.cover`,
 * see api-v1-products/lib/listing-cover.ts `CoverProvenance`). Only the
 * fields needed for the disclosure and the source/license credit are read.
 */
import { isGeneratedImageUrl, normalizeImageUrl } from "@/lib/image";

export const COVER_DISCLOSURE = "Reference image; not a photograph of the listed item";

export type CoverCredit = {
  sourcePageUrl: string;
  license: string;
  licenseUrl: string | null;
  artist: string | null;
  disclosure: string;
};

function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function text(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  // Artist credits from Commons may carry markup; keep plain text only.
  const plain = value.replace(/<[^>]*>/g, "").trim();
  return plain ? plain.slice(0, max) : null;
}

export function getCoverCredit(metadata: unknown): CoverCredit | null {
  if (!metadata || typeof metadata !== "object") return null;
  const cover = (metadata as Record<string, unknown>).cover;
  if (!cover || typeof cover !== "object") return null;
  const record = cover as Record<string, unknown>;
  if (record.kind !== "reference") return null;
  const sourcePageUrl = httpsUrl(record.sourcePageUrl);
  const license = text(record.license, 80);
  if (!sourcePageUrl || !license) return null;
  return {
    sourcePageUrl,
    license,
    licenseUrl: httpsUrl(record.licenseUrl),
    artist: text(record.artist),
    disclosure: COVER_DISCLOSURE,
  };
}

/**
 * AI-generated detection for the EU AI Act Art 50 visible label.
 *
 * Source of truth: `posts.metadata.image_sources[<url>].kind === "generated"`
 * — recorded by every current image writer (cover-ensure, place-cover,
 * image-pipeline, cover-search, product create/update, Telegram/WhatsApp bots;
 * backend contract in `_shared/image-sources.ts`). Legacy fallback: the
 * pre-provenance `generated-covers/` storage-path pattern, for rows written
 * before image_sources existed. `title-card` is deliberately NOT AI output —
 * a deterministic local render; the backend keeps the kinds distinct and this
 * predicate must not blur them.
 */
export function isAiGeneratedImage(imageUrl: string | undefined, metadata: unknown): boolean {
  if (isGeneratedImageUrl(imageUrl)) return true;
  if (!imageUrl || !metadata || typeof metadata !== "object") return false;
  const sources = (metadata as Record<string, unknown>).image_sources;
  if (!sources || typeof sources !== "object" || Array.isArray(sources)) return false;
  const map = sources as Record<string, unknown>;
  const normalized = normalizeImageUrl(imageUrl);
  const candidates = [imageUrl, normalized].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return candidates.some((key) => {
    const entry = map[key];
    return (
      !!entry &&
      typeof entry === "object" &&
      (entry as Record<string, unknown>).kind === "generated"
    );
  });
}
