/**
 * A stored cover for a listing created from WhatsApp.
 *
 * The bot accepts a photo but does not re-host it: the Meta media URL expires,
 * so it is not a durable listing image. The listing must still store at least
 * one image (the database backstop rejects zero-image inserts), and the
 * deterministic title card is rendered locally from the listing's own title
 * and description. It costs no network call, is byte-stable for the same
 * input, and is stored owner-scoped and read back/verified by the same floor
 * the API create/update paths use.
 */

import { uploadImage } from "../../api-v1-images/lib/storage.ts";
import { downloadImage } from "../../_shared/image-utils.ts";
import {
  type CoverInput,
  type TitleCardCoverProvenance,
  titleCardFloor,
} from "../../api-v1-products/lib/listing-cover.ts";

export interface BotCoverDependencies {
  /** Store bytes and return the public URL. */
  store?: (path: string, bytes: Uint8Array, contentType: string) => Promise<string>;
  /** Read the stored object back for the hash check. */
  verify?: (url: string) => Promise<Uint8Array>;
  /** Render the card; overridable for a hermetic test. */
  render?: (title: string, description: string) => Uint8Array;
}

export async function ensureBotListingCover(
  input: CoverInput,
  userId: string,
  supabase: Parameters<typeof uploadImage>[0],
  deps: BotCoverDependencies = {},
): Promise<{ images: string[]; cover: TitleCardCoverProvenance }> {
  const store = deps.store ??
    (async (path, bytes, contentType) =>
      (await uploadImage(supabase, "food-images", path, bytes, contentType)).publicUrl);

  return await titleCardFloor(
    input,
    userId,
    store,
    deps.verify ?? downloadImage,
    deps.render,
  );
}
