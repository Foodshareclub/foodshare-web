/** Listing covers are durable Supabase references, never temporary search URLs. */
import { RateLimitError, ServerError, ValidationError } from "../../_shared/errors.ts";
import { checkRateLimit, uploadImage } from "../../api-v1-images/lib/storage.ts";
import { downloadImage } from "../../_shared/image-utils.ts";
import {
  coverSearchContext,
  matchesLocationName,
  type ReferenceMatch,
  requiresNamedLocation,
  searchListingReference,
} from "./listing-cover-search.ts";
import { resolveRealisticCover } from "./realistic-covers-catalog.ts";
import { type GeneratedCover, generateListingCover } from "./listing-cover-generation.ts";
import { renderTitleCard } from "../../api-v1-images/lib/cover-title-card.ts";
export { coverSearchContext } from "./listing-cover-search.ts";
export { resolveRealisticCover } from "./realistic-covers-catalog.ts";

export interface CoverInput {
  title: string;
  description?: string;
  postType: string;
  images: string[];
  excludePageIds?: number[];
  excludeUrls?: string[];
  requireSubjectMatch?: boolean;
}
/**
 * Provenance for a derived cover, stored in `posts.metadata.cover`.
 *
 * Deliberately flat: the column is heterogeneous JSONB (reference, generated
 * and title-card records, plus legacy shapes) and readers are best-effort
 * summaries with fallbacks. Tier-specific fields are optional; each
 * variant's writer fills in what it knows:
 *   reference  -> provider/model/query/matchScope + license fields
 *   generated  -> provider/model/query/matchScope
 *   title-card -> renderer (deterministic local render from title/description)
 */
export interface CoverProvenance {
  kind: "reference" | "generated" | "title-card";
  provider?: "wikimedia-commons" | "zai" | "realistic-catalog";
  renderer?: "local-png-v1";
  model?: string;
  contextHash: string;
  matchedAt: string;
  query?: string;
  matchScope?: "subject" | "category";
  locationNameVerified?: true;
  confidence?: number;
  sourcePageUrl?: string;
  sourceImageUrl?: string;
  pageId?: number;
  license?: string;
  licenseUrl?: string;
  artist?: string;
  disclosure: string;
}
export function rasterType(bytes: Uint8Array): "png" | "jpeg" | "webp" {
  if (bytes.length < 12 || bytes.length > 5 * 1024 * 1024) {
    throw new ServerError("Cover has an invalid size");
  }
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) return "png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg";
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  throw new ServerError("Cover is not a supported raster image");
}
export interface CoverDependencies {
  quota(): Promise<boolean>;
  search(input: CoverInput): Promise<ReferenceMatch>;
  generate?(input: CoverInput): Promise<GeneratedCover>;
  download(url: string): Promise<Uint8Array>;
  store(path: string, bytes: Uint8Array, contentType: string): Promise<string>;
  verify(url: string): Promise<Uint8Array>;
  /** Tier-3 floor renderer seam (tests); production uses renderTitleCard. */
  render?(title: string, description: string): Uint8Array;
}
/**
 * An unmatched title is a client-actionable request problem (the caller can
 * upload a photo), not an internal failure. Returning a ServerError here made
 * a schema-valid imageless create fail with an opaque 500.
 */
function coverUnavailable(): ValidationError {
  const message = "No automatic cover matched this listing; add a photo";
  return new ValidationError(message, [
    { field: "images", code: "COVER_UNAVAILABLE", message },
  ]);
}

/** The emergency catalog is usable only after a relevant, durable object readback. */
export async function verifiedCatalogCover(
  input: CoverInput,
  excludeUrls: string[],
  verify: CoverDependencies["verify"] = downloadImage,
): Promise<{ images: string[]; cover: CoverProvenance }> {
  // This catalog contains food and fridges, not the other listing categories.
  if (input.postType !== "food" && input.postType !== "fridge") {
    throw coverUnavailable();
  }
  const realistic = resolveRealisticCover({ ...input, excludeUrls });
  if (input.postType === "fridge" && realistic.subject !== "fridge") {
    throw coverUnavailable();
  }
  if (!realistic.subjectMatched && input.postType !== "fridge") {
    throw coverUnavailable();
  }
  rasterType(await verify(realistic.url));
  const contextHash = [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(coverSearchContext(input))),
    ),
  ].map((value) => value.toString(16).padStart(2, "0")).join("");
  return {
    images: [realistic.url],
    cover: {
      kind: "reference" as const,
      provider: "realistic-catalog" as const,
      model: "curated-s3-v1",
      contextHash,
      matchedAt: new Date().toISOString(),
      query: coverSearchContext(input),
      matchScope: "category" as const,
      sourceImageUrl: realistic.url,
      disclosure: "Reference image; not a photograph of the listed item",
    },
  };
}
export async function ensureListingCover(
  input: CoverInput,
  userId: string,
  dependencies: CoverDependencies,
): Promise<{ images: string[]; cover?: CoverProvenance }> {
  if (input.images.length) return { images: input.images };
  if (!await dependencies.quota()) throw new RateLimitError("Cover search quota exceeded");
  const verifyLocationName = requiresNamedLocation(input);
  let match: ReferenceMatch | undefined;
  let generated: GeneratedCover | undefined;
  let bytes: Uint8Array;
  let format: ReturnType<typeof rasterType>;
  try {
    match = await dependencies.search(input);
    if (
      input.requireSubjectMatch &&
      (match.scope !== "subject" ||
        (verifyLocationName && !matchesLocationName(match.candidate, input.title)))
    ) throw coverUnavailable();
    bytes = await dependencies.download(match.candidate.imageUrl);
    format = rasterType(bytes);
  } catch (error) {
    if (!dependencies.generate) throw error;
    generated = await dependencies.generate(input);
    bytes = await dependencies.download(generated.imageUrl);
    format = rasterType(bytes);
  }
  const hex = (buffer: ArrayBuffer) =>
    [...new Uint8Array(buffer)].map((v) => v.toString(16).padStart(2, "0")).join("");
  const digest = hex(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  const contextHash = hex(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(coverSearchContext(input))),
  );
  const path = `${userId}/${
    generated ? "generated-covers" : "reference-covers"
  }/${digest}.${format}`;
  const url = await dependencies.store(path, bytes, `image/${format}`);
  const readback = await dependencies.verify(url);
  if (hex(await crypto.subtle.digest("SHA-256", new Uint8Array(readback))) !== digest) {
    throw new ServerError("Cover public readback verification failed");
  }
  return {
    images: [url],
    cover: generated
      ? {
        kind: "generated",
        provider: "zai",
        model: generated.model,
        contextHash,
        matchedAt: new Date().toISOString(),
        query: coverSearchContext(input),
        matchScope: "subject",
        disclosure: "AI-generated illustration; not a photograph of the listed item",
        // Do not publish temporary signed provider URLs or invent a license/confidence.
      }
      : match
      ? {
        kind: "reference",
        provider: "wikimedia-commons",
        model: match.model,
        contextHash,
        matchedAt: new Date().toISOString(),
        query: match.query,
        matchScope: match.scope,
        ...(verifyLocationName ? { locationNameVerified: true as const } : {}),
        confidence: match.confidence,
        sourcePageUrl: match.candidate.sourcePageUrl,
        sourceImageUrl: match.candidate.imageUrl,
        pageId: match.candidate.pageId,
        license: match.candidate.license,
        licenseUrl: match.candidate.licenseUrl,
        artist: match.candidate.artist,
        disclosure: "Reference image; not a photograph of the listed item",
      }
      : undefined,
  };
}
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

/**
 * Tier-3 floor: the deterministic local title card rendered from the
 * listing's own title + description (cover-title-card.ts). Zero external
 * calls, byte-stable for the same input. Stored owner-scoped and
 * content-addressed, then read back and hash-verified exactly like the
 * ladder's outputs. A floor failure propagates loudly: there is no silent
 * path to a zero-image row.
 */
export async function titleCardFloor(
  input: CoverInput,
  userId: string,
  store: (path: string, bytes: Uint8Array, contentType: string) => Promise<string>,
  verify: (url: string) => Promise<Uint8Array>,
  render: (title: string, description: string) => Uint8Array = renderTitleCard,
): Promise<{ images: string[]; cover: CoverProvenance }> {
  const bytes = render(input.title, input.description ?? "");
  const format = rasterType(bytes);
  const digest = await sha256Hex(bytes);
  const path = `${userId}/title-cards/${digest}.${format}`;
  const url = await store(path, bytes, `image/${format}`);
  const readback = await verify(url);
  if (await sha256Hex(readback) !== digest) {
    throw new ServerError("Cover public readback verification failed");
  }
  return {
    images: [url],
    cover: {
      kind: "title-card",
      renderer: "local-png-v1",
      contextHash: await sha256Hex(new TextEncoder().encode(coverSearchContext(input))),
      matchedAt: new Date().toISOString(),
      disclosure:
        "Rendered locally from the listing title and description; not a photograph of the listed item",
    },
  };
}

/**
 * The production fallback when the ladder cannot produce a cover: try the
 * curated catalog, then the deterministic title card. Exporting this keeps the
 * catalog-to-floor wiring testable without network calls; `createListingCover`
 * reaches it only when no dependency overrides are injected.
 */
export async function fallbackCover(
  input: CoverInput,
  userId: string,
  excludeUrls: string[],
  store: (path: string, bytes: Uint8Array, contentType: string) => Promise<string>,
  verify: (url: string) => Promise<Uint8Array>,
  render: (title: string, description: string) => Uint8Array = renderTitleCard,
): Promise<{ images: string[]; cover: CoverProvenance }> {
  try {
    return await verifiedCatalogCover(input, excludeUrls, verify);
  } catch {
    // Tier-3 floor: the curated catalog only covers food/fridge listings
    // with a subject-matched, readback-verified object; every other case
    // (and every catalog failure) lands the deterministic title card
    // rendered from the listing's own title + description. Contexts that
    // reach here must persist >=1 image or fail loudly — never a
    // client-actionable 400 for a missing cover, never a silent
    // zero-image row.
    return await titleCardFloor(input, userId, store, verify, render);
  }
}

export async function createListingCover(
  input: CoverInput,
  userId: string,
  supabase: Parameters<typeof uploadImage>[0],
  _requestId: string,
  overrides?: Partial<CoverDependencies>,
) {
  const excludePageIds = input.excludePageIds ? [...input.excludePageIds] : [];
  const excludeUrls = input.excludeUrls ? [...input.excludeUrls] : [];

  // Query existing active covers to guarantee distinct photos and prevent duplicate placeholders
  if (
    excludePageIds.length === 0 && excludeUrls.length === 0 && supabase &&
    typeof (supabase as unknown as { from?: unknown }).from === "function"
  ) {
    try {
      const db = supabase as unknown as {
        from: (table: string) => {
          select: (cols: string) => {
            eq: (col: string, val: unknown) => {
              limit: (
                n: number,
              ) => Promise<{ data?: Array<{ images?: unknown; metadata?: unknown }> }>;
            };
          };
        };
      };
      const { data: activePosts } = await db
        .from("posts")
        .select("images, metadata")
        .eq("is_active", true)
        .limit(200);

      if (activePosts) {
        for (const p of activePosts) {
          const meta = p.metadata as { cover?: { pageId?: unknown } } | undefined;
          const pageId = meta?.cover?.pageId;
          if (typeof pageId === "number") excludePageIds.push(pageId);
          if (Array.isArray(p.images)) {
            for (const img of p.images) {
              if (typeof img === "string") excludeUrls.push(img);
            }
          }
        }
      }
    } catch {
      // Non-fatal deduplication lookup
    }
  }

  const distinctInput: CoverInput = {
    ...input,
    excludePageIds,
    excludeUrls,
  };

  const store = overrides?.store ??
    (async (path: string, bytes: Uint8Array, contentType: string) =>
      (await uploadImage(supabase, "food-images", path, bytes, contentType)).publicUrl);
  const verify = overrides?.verify ?? downloadImage;
  // Capture before the catch: `if (overrides || ...) throw` narrows
  // `overrides` to undefined on the floor path, so reading it there would
  // not type-check.
  const render = overrides?.render;
  try {
    return await ensureListingCover(distinctInput, userId, {
      quota: overrides?.quota ?? (() => checkRateLimit(userId, supabase)),
      search: overrides?.search ?? ((context) => searchListingReference(context)),
      generate: overrides?.generate ?? generateListingCover,
      download: overrides?.download ?? downloadImage,
      store,
      verify,
    });
  } catch (err) {
    // A caller that injects overrides (cover-search, AI enrichment) opts out
    // of the floor: its error must stay loud. Only the default production
    // wiring, as used by the update path, falls through to the catalog and
    // then the title card.
    if (overrides || input.requireSubjectMatch || err instanceof RateLimitError) {
      throw err;
    }
    return await fallbackCover(input, userId, excludeUrls, store, verify, render);
  }
}
