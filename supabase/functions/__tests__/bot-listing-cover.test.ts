/**
 * The WhatsApp bot's listing cover is stored, verified and durable.
 *
 * The bot does not re-host the Meta photo, so it must not persist that
 * temporary URL. `ensureBotListingCover` renders the deterministic title card
 * from the listing's own text, stores it and reads it back for the hash check.
 * This test injects store/verify, so it exercises the real render and floor
 * without storage credentials or network access.
 */

import { assert, assertEquals } from "@std/assert";
import { ensureBotListingCover } from "../whatsapp-bot-foodshare/lib/listing-cover.ts";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STORAGE_ORIGIN = "https://api.foodshare.club/storage/v1/object/public/food-images";

Deno.test("bot listing cover: renders, stores and verifies a title card", async () => {
  let stored: Uint8Array | undefined;
  let storedType = "";

  const result = await ensureBotListingCover(
    {
      title: "Fresh vegetable boxes",
      description: "Three boxes available this afternoon near the library.",
      postType: "food",
      images: [],
    },
    OWNER,
    undefined as never, // store is injected; the client is never touched
    {
      store: async (path, bytes, contentType) => {
        stored = bytes;
        storedType = contentType;
        return `${STORAGE_ORIGIN}/${path}`;
      },
      verify: async () => {
        assert(stored, "verify must run after store");
        return stored;
      },
    },
  );

  assertEquals(result.images.length, 1);
  assert(result.images[0].startsWith(`${STORAGE_ORIGIN}/${OWNER}/title-cards/`));
  assertEquals(result.cover.kind, "title-card");
  assertEquals(result.cover.renderer, "local-png-v1");
  assertEquals(storedType, "image/png");
  assert((stored?.length ?? 0) >= 8, "a real title card must be rendered");
  assertEquals(Array.from((stored ?? []).slice(0, 8)), [
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
  ]);
});
