/**
 * Per-image source recording for listing images.
 *
 * `posts.metadata.cover` describes ONE image — the cover. `posts.images` is a
 * list of up to three, and the gallery slots behind the cover had no recorded
 * source at all: an audit could not tell an AI illustration from a photograph
 * of the actual item once a listing carried more than one image.
 *
 * `posts.metadata.image_sources` closes that gap. It is a map keyed by image
 * URL, not an array parallel to `posts.images`, because the image list is
 * reordered (the cover ladder promotes the first live URL to the front) and
 * truncated to three by the enrich path — index arithmetic would desync on
 * every write. URLs are content-addressed, so they are stable identities.
 *
 * The kind vocabulary is the estate's own, not a new one:
 *
 *   owned       the listing owner's own photograph (upload, Telegram ingest)
 *   fetched     retrieved from the internet (Commons reference, a1/a2, catalog)
 *   generated   AI-generated (z.ai, FLUX)
 *   title-card  rendered locally from the listing's own title + description
 *
 * `title-card` stays distinct on purpose. Folding it into `generated` would
 * label a deterministic local render as AI output; folding it into `owned`
 * would claim the owner made it. Neither is true, and the AI-Act marking
 * obligations differ between them.
 *
 * A URL with no entry means "source not recorded" — which is the truth for
 * legacy rows and for images this writer did not place. Absence is never
 * guessed into a kind.
 */

/** The source kind of one stored image. */
export type ImageSourceKind = "owned" | "fetched" | "generated" | "title-card";

/**
 * What is known about one image's source. `kind` and `recordedAt` are always
 * present; the rest is best-effort detail copied from the writer that placed
 * the image, so the audit spine stays small and the cover's own provenance
 * (`metadata.cover`) remains the rich record for the cover.
 *
 * A type alias, not an interface: only object-literal type aliases get the
 * implicit index signature that makes the map assignable to the `Json`
 * column type the Supabase client writes through.
 */
export type ImageSource = {
  kind: ImageSourceKind;
  /** ISO timestamp of the write that recorded this entry. */
  recordedAt: string;
  provider?: string;
  model?: string;
  /** Original source page or image URL, for a fetched image. */
  sourceUrl?: string;
  license?: string;
};

/** `posts.metadata.image_sources` as stored. */
export type ImageSources = Record<string, ImageSource>;

/** The provenance shapes a cover writer hands back; narrowed structurally. */
interface CoverLike {
  kind?: unknown;
  provider?: unknown;
  model?: unknown;
  sourceImageUrl?: unknown;
  sourcePageUrl?: unknown;
  license?: unknown;
}

/**
 * Map a cover provenance kind onto the per-image vocabulary.
 *
 * `reference` is the estate's name for an internet-fetched image, so it
 * becomes `fetched`. An unrecognised kind returns null: the caller records
 * nothing rather than inventing a kind.
 */
export function imageSourceKind(cover: CoverLike | null | undefined): ImageSourceKind | null {
  switch (cover?.kind) {
    case "reference":
      return "fetched";
    case "generated":
      return "generated";
    case "title-card":
      return "title-card";
    default:
      return null;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Build the entries for images this writer placed itself.
 *
 * `cover` supplies the tier-specific detail when the placed image IS the
 * cover; the remaining URLs are recorded with the kind the caller states for
 * them (a fetched candidate set, an owner upload set).
 */
export function placedImageSources(input: {
  images: string[];
  kind: ImageSourceKind;
  cover?: CoverLike | null;
  recordedAt?: string;
}): ImageSources {
  const recordedAt = input.recordedAt ?? new Date().toISOString();
  const sources: ImageSources = {};
  input.images.forEach((url, index) => {
    if (typeof url !== "string" || url.length === 0) return;
    const isCover = index === 0;
    const detail = isCover ? input.cover : undefined;
    sources[url] = {
      kind: input.kind,
      recordedAt,
      ...(text(detail?.provider) ? { provider: text(detail?.provider) } : {}),
      ...(text(detail?.model) ? { model: text(detail?.model) } : {}),
      ...(text(detail?.sourceImageUrl) || text(detail?.sourcePageUrl)
        ? { sourceUrl: text(detail?.sourceImageUrl) ?? text(detail?.sourcePageUrl) }
        : {}),
      ...(text(detail?.license) ? { license: text(detail?.license) } : {}),
    };
  });
  return sources;
}

/**
 * Merge freshly recorded entries into the stored map and prune URLs that are
 * no longer live.
 *
 * Pruning matters: a removed image must not leave a source entry behind that
 * reads as a live claim about an object the listing no longer references.
 * Entries for surviving URLs that this write did not re-place are preserved —
 * an earlier writer recorded them, and overwriting with nothing would erase
 * the only record that exists.
 */
export function mergeImageSources(
  existing: unknown,
  entries: ImageSources,
  liveImages: string[],
): ImageSources {
  const prior: ImageSources = existing && typeof existing === "object" && !Array.isArray(existing)
    ? (existing as ImageSources)
    : {};
  const merged: ImageSources = {};
  for (const url of liveImages) {
    if (typeof url !== "string" || url.length === 0) continue;
    const fresh = entries[url];
    if (fresh) {
      merged[url] = fresh;
      continue;
    }
    const kept = prior[url];
    if (kept && typeof kept === "object" && typeof kept.kind === "string") {
      merged[url] = kept;
    }
  }
  return merged;
}

/**
 * The per-image map for a write that places nothing and reorders/keeps what
 * is already there: preserve prior entries, drop the rest.
 */
export function preservedImageSources(existing: unknown, liveImages: string[]): ImageSources {
  return mergeImageSources(existing, {}, liveImages);
}
