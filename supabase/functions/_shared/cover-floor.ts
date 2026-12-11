/**
 * The shared deterministic title-card floor.
 *
 * Both cover paths must render the same card, store the same bytes at the same
 * owner-scoped content-addressed path, read it back and verify the hash before
 * any listing keeps the URL. This module owns that sequence so the two callers
 * cannot drift:
 *
 *   api-v1-products/lib/listing-cover.ts  -> path prefix `title-cards`
 *   api-v1-images/lib/cover-ensure.ts     -> path prefix `cover-ensure`
 *
 * The bucket and the provenance timestamp field stay with the caller: the
 * products path stores in `food-images` and reports `matchedAt`, the repair
 * route stores in `posts` and reports `ensuredAt`. Those are external shapes
 * and are deliberately unchanged.
 */

import { ServerError } from "./errors.ts";
import { coverSearchContext } from "./cover-search-context.ts";

export type RasterFormat = "png" | "jpeg" | "webp";

/** Magic-byte validation for every cover object. */
export function rasterType(bytes: Uint8Array): RasterFormat {
  if (bytes.length < 12 || bytes.length > 5 * 1024 * 1024) {
    throw new ServerError("Cover has an invalid size");
  }
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) return "png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg";
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  throw new ServerError("Cover is not a supported raster image");
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export interface TitleCardInput {
  title: string;
  description?: string;
  postType: string;
}

export interface StoredTitleCard {
  url: string;
  path: string;
  digest: string;
  format: RasterFormat;
  contextHash: string;
}

/**
 * Render, store and readback-verify one title card.
 *
 * The context hash is computed from the listing's title, description and
 * post type with `images: []`, which is the state every floor path runs in.
 * A broken render, store or readback propagates: there is no silent path to a
 * zero-image row.
 */
export async function storeTitleCardFloor(
  input: TitleCardInput,
  ownerId: string,
  pathPrefix: string,
  store: (path: string, bytes: Uint8Array, contentType: string) => Promise<string>,
  verify: (url: string) => Promise<Uint8Array>,
  render: (title: string, description: string) => Uint8Array,
): Promise<StoredTitleCard> {
  const bytes = render(input.title, input.description ?? "");
  const format = rasterType(bytes);
  const digest = await sha256Hex(bytes);
  const path = `${ownerId}/${pathPrefix}/${digest}.${format}`;
  const url = await store(path, bytes, `image/${format}`);
  const readback = await verify(url);
  if (await sha256Hex(readback) !== digest) {
    throw new ServerError("Cover public readback verification failed");
  }
  const contextHash = await sha256Hex(
    new TextEncoder().encode(coverSearchContext({ ...input, images: [] })),
  );
  return { url, path, digest, format, contextHash };
}
