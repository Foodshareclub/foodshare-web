/**
 * Product API v1 Transformers — 10x SEO
 * Adds agnostic canonical fields without breaking snake_case contract
 */

import { transformCategory, transformProfileSummary } from "./transformers.ts";
import { slugify } from "./utils.ts";

export function transformProduct(data: Record<string, unknown>) {
  // Return raw database format (snake_case) for web compatibility
  const raw = { ...data } as Record<string, unknown>;
  // The edit revision is separate from analytics/sync updates.
  raw.version = raw.version ?? null;
  // Legacy cover-repair round-trips and client edits can persist the same
  // URL more than once in `images`; the listing carousel renders one entry
  // per occurrence (t_a0bd9af5). Dedupe preserving first-occurrence order;
  // non-string entries pass through untouched and stored rows are not
  // mutated — this normalizes the transformed read output only.
  if (Array.isArray(raw.images)) {
    const seen = new Set<string>();
    raw.images = (raw.images as unknown[]).filter((url: unknown) => {
      if (typeof url !== "string") return true;
      if (seen.has(url)) return false;
      seen.add(url);
      return true;
    });
  }
  const point = raw.location_json as { type?: string; coordinates?: unknown[] } | null;
  if (point?.type === "Point" && Array.isArray(point.coordinates)) {
    const [longitude, latitude] = point.coordinates;
    if (typeof latitude === "number" && typeof longitude === "number") {
      raw.latitude ??= latitude;
      raw.longitude ??= longitude;
    }
  }
  // AI Act Art. 50 disclosure (t_3fdc6f25): surface the stored
  // metadata.ai_description_assisted mark as a first-class payload field so
  // list, feed and detail clients can render the label without parsing the
  // metadata blob. Always present: true = AI-assisted, false = unlabeled.
  const productMeta = raw.metadata;
  raw.description_ai_assisted = typeof productMeta === "object" && productMeta !== null &&
    (productMeta as Record<string, unknown>).ai_description_assisted === true;
  const id = raw.id as number | string | undefined;
  const postSlug = (raw.post_slug as string) || (raw.slug as string) || "";
  const postName = (raw.post_name as string) || (raw.title as string) || "";
  const computedSlug = postSlug || slugify(postName);
  const canonicalSlug = id ? `${id}-${computedSlug}` : computedSlug;
  const baseUrl = Deno.env.get("SITE_URL") || Deno.env.get("NEXT_PUBLIC_SITE_URL") ||
    "https://foodshare.club";
  // Add agnostic SEO fields (non-breaking)
  if (id && !raw.slug) raw.slug = computedSlug;
  if (id && !raw.post_slug) raw.post_slug = computedSlug;
  if (id) {
    raw.canonical_slug = canonicalSlug;
    raw.canonicalSlug = canonicalSlug;
    raw.canonical_url = `${baseUrl}/product/${canonicalSlug}`;
    raw.canonicalUrl = `${baseUrl}/product/${canonicalSlug}`;
  }
  return raw;
}

export function transformProductDetail(data: Record<string, unknown>) {
  const base = transformProduct(data);
  const profile = data.profile as Record<string, unknown> | null;
  const category = data.category as Record<string, unknown> | null;

  const profileSummary = transformProfileSummary(profile);
  return {
    ...base,
    user: profileSummary ? { ...profileSummary, memberSince: profile?.created_at ?? null } : null,
    category: transformCategory(category),
  };
}
