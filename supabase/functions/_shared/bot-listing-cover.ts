/**
 * A stored cover for a listing created by a chat bot or a partner sync.
 *
 * These writers do not re-host a temporary photo, so the listing must still
 * store at least one durable image (the database backstop rejects zero-image
 * inserts). The deterministic title card is rendered locally from the
 * listing's own title and description. It costs no network call, is
 * byte-stable for the same input, and is stored owner-scoped and read
 * back/verified by the same floor the API create/update paths use.
 */

import { renderTitleCard } from "../api-v1-images/lib/cover-title-card.ts";
import { uploadImage } from "../api-v1-images/lib/storage.ts";
import { downloadImage } from "./image-utils.ts";
import { storeTitleCardFloor } from "./cover-floor.ts";

export interface BotCoverProvenance {
  kind: "title-card";
  renderer: "local-png-v1";
  contextHash: string;
  matchedAt: string;
  disclosure: string;
}

export interface BotCoverInput {
  title: string;
  description?: string;
  postType: string;
}

export interface BotCoverDependencies {
  /** Store bytes and return the public URL. */
  store?: (path: string, bytes: Uint8Array, contentType: string) => Promise<string>;
  /** Read the stored object back for the hash check. */
  verify?: (url: string) => Promise<Uint8Array>;
  /** Render the card; overridable for a hermetic test. */
  render?: (title: string, description: string) => Uint8Array;
}

export async function ensureBotListingCover(
  input: BotCoverInput,
  userId: string,
  supabase: Parameters<typeof uploadImage>[0],
  deps: BotCoverDependencies = {},
): Promise<{ images: string[]; cover: BotCoverProvenance }> {
  const store = deps.store ??
    (async (path, bytes, contentType) =>
      (await uploadImage(supabase, "food-images", path, bytes, contentType)).publicUrl);

  const card = await storeTitleCardFloor(
    input,
    userId,
    "title-cards",
    store,
    deps.verify ?? downloadImage,
    deps.render ?? renderTitleCard,
  );

  return {
    images: [card.url],
    cover: {
      kind: "title-card",
      renderer: "local-png-v1",
      contextHash: card.contextHash,
      matchedAt: new Date().toISOString(),
      disclosure:
        "Rendered locally from the listing title and description; not a photograph of the listed item",
    },
  };
}
