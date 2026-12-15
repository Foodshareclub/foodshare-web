/**
 * Per-image source recording is the audit spine, so its rules are pinned here.
 *
 * The contract under test: `posts.metadata.image_sources` is a URL-keyed map
 * of { kind, recordedAt, ...detail }; the kind vocabulary is the estate's own
 * (owned / fetched / generated / title-card); a removed URL is pruned; a
 * surviving URL keeps the entry an earlier writer recorded; an unrecognised
 * cover tier records nothing rather than guessing.
 */

import { assertEquals } from "@std/assert";
import {
  imageSourceKind,
  mergeImageSources,
  placedImageSources,
  preservedImageSources,
} from "../_shared/image-sources.ts";

const ORIGIN = "https://api.foodshare.club/storage/v1/object/public/posts/u";
const A = `${ORIGIN}/a.jpg`;
const B = `${ORIGIN}/b.jpg`;
const C = `${ORIGIN}/c.jpg`;
const D = `${ORIGIN}/d.jpg`;

Deno.test("image sources: cover kinds map onto the per-image vocabulary", () => {
  assertEquals(imageSourceKind({ kind: "reference" }), "fetched");
  assertEquals(imageSourceKind({ kind: "generated" }), "generated");
  assertEquals(imageSourceKind({ kind: "title-card" }), "title-card");
  // An unrecognised kind records nothing; callers must not invent a tier.
  assertEquals(imageSourceKind({ kind: "something-else" }), null);
  assertEquals(imageSourceKind(null), null);
  assertEquals(imageSourceKind(undefined), null);
  assertEquals(imageSourceKind({}), null);
});

Deno.test("image sources: the cover entry carries the tier detail, the rest do not", () => {
  const sources = placedImageSources({
    images: [A, B],
    kind: "fetched",
    cover: {
      kind: "reference",
      provider: "wikimedia-commons",
      model: "commons-search-v1",
      sourceImageUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/x.jpg",
      license: "CC0",
    },
    recordedAt: "2026-12-14T00:00:00.000Z",
  });
  assertEquals(Object.keys(sources), [A, B]);
  assertEquals(sources[A], {
    kind: "fetched",
    recordedAt: "2026-12-14T00:00:00.000Z",
    provider: "wikimedia-commons",
    model: "commons-search-v1",
    sourceUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/x.jpg",
    license: "CC0",
  });
  // A gallery slot has no tier detail of its own; inventing one would be a
  // false claim about an image this call did not describe.
  assertEquals(sources[B], { kind: "fetched", recordedAt: "2026-12-14T00:00:00.000Z" });
});

Deno.test("image sources: an owner upload records owned with no fabricated detail", () => {
  const sources = placedImageSources({ images: [A], kind: "owned" });
  assertEquals(Object.keys(sources[A]), ["kind", "recordedAt"]);
  assertEquals(sources[A].kind, "owned");
  assertEquals(typeof sources[A].recordedAt, "string");
});

Deno.test("image sources: merge prunes removed URLs and preserves untouched survivors", () => {
  const prior = placedImageSources({ images: [A, B, C], kind: "owned" });
  // The listing now shows [B, D]: B survives, A and C are gone, D is new.
  const merged = mergeImageSources(
    { [A]: prior[A], [B]: prior[B], [C]: prior[C] },
    placedImageSources({ images: [D], kind: "fetched" }),
    [B, D],
  );
  assertEquals(Object.keys(merged).sort(), [B, D].sort());
  assertEquals(merged[B], prior[B], "a surviving URL keeps the earlier writer's entry");
  assertEquals(merged[D].kind, "fetched");
});

Deno.test("image sources: a fresh entry outranks the prior one for the same URL", () => {
  const prior = placedImageSources({ images: [A], kind: "owned" });
  const merged = mergeImageSources(
    { [A]: prior[A] },
    placedImageSources({ images: [A], kind: "generated" }),
    [A],
  );
  assertEquals(merged[A].kind, "generated");
});

Deno.test("image sources: merge tolerates a missing or malformed prior map", () => {
  const entries = placedImageSources({ images: [A], kind: "generated" });
  assertEquals(Object.keys(mergeImageSources(undefined, entries, [A])), [A]);
  assertEquals(Object.keys(mergeImageSources(null, entries, [A])), [A]);
  assertEquals(Object.keys(mergeImageSources([], entries, [A])), [A]);
  assertEquals(Object.keys(mergeImageSources("nope", entries, [A])), [A]);
  // A prior entry with no kind is not a record; it is dropped, not copied.
  assertEquals(mergeImageSources({ [A]: { recordedAt: "x" } }, {}, [A]), {});
});

Deno.test("image sources: preserve-only keeps survivors and drops the rest", () => {
  const prior = {
    [A]: { kind: "owned" as const, recordedAt: "2026-12-01T00:00:00.000Z" },
    [B]: { kind: "fetched" as const, recordedAt: "2026-12-01T00:00:00.000Z" },
  };
  assertEquals(Object.keys(preservedImageSources(prior, [B])), [B]);
  assertEquals(preservedImageSources(prior, [B])[B], prior[B]);
  assertEquals(preservedImageSources(prior, []), {});
});

Deno.test("image sources: empty and non-string URLs are skipped, never keyed", () => {
  const sources = placedImageSources({ images: ["", A], kind: "owned" });
  assertEquals(Object.keys(sources), [A]);
  assertEquals(mergeImageSources({}, {}, [null as unknown as string, ""]), {});
});
