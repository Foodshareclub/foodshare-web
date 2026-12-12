/** The partner fallback reuses a stored card, or generates one for its owner. */

import { assert, assertEquals } from "@std/assert";
import { ensurePartnerCover, isTitleCardUrl } from "../_shared/partner-sync/cover.ts";

const SYSTEM = "00000000-0000-0000-0000-000000000001";
const OWNER = "11111111-1111-4111-8111-111111111111";
const CARD = "https://api.foodshare.club/storage/v1/object/public/food-images/title-cards/card.png";
const PROVENANCE = { kind: "title-card", renderer: "local-png-v1" };

Deno.test("partner cover: reuses a stored title card without generating", async () => {
  let calls = 0;
  const result = await ensurePartnerCover(
    {
      title: "Sunrise Fridge",
      address: "123 Main St",
      locationType: "Outside",
      current: {
        images: [CARD],
        cover: PROVENANCE,
        profileId: OWNER,
      },
      fallbackOwnerId: SYSTEM,
    },
    {
      generate: () => {
        calls += 1;
        throw new Error("must not generate when a card is stored");
      },
    },
  );

  assertEquals(calls, 0);
  assertEquals(result.images, [CARD]);
  assertEquals(result.cover, PROVENANCE);
  assert(isTitleCardUrl(CARD));
});

Deno.test("partner cover: generates for the current owner from the record text", async () => {
  let owner = "";
  let input: { title: string; description: string; postType: string } | undefined;
  const result = await ensurePartnerCover(
    {
      title: "Sunrise Fridge",
      address: "123 Main St",
      locationType: "Outside",
      current: { images: [], profileId: OWNER },
      fallbackOwnerId: SYSTEM,
    },
    {
      generate: (value, ownerId) => {
        input = value;
        owner = ownerId;
        return Promise.resolve({ images: [CARD], cover: PROVENANCE });
      },
    },
  );

  assertEquals(owner, OWNER);
  assertEquals(input, {
    title: "Sunrise Fridge",
    description: "123 Main St · Outside",
    postType: "fridge",
  });
  assertEquals(result.images, [CARD]);
  assertEquals(result.cover, PROVENANCE);
});

Deno.test("partner cover: falls back to the system owner when unlisted", async () => {
  let owner = "";
  await ensurePartnerCover(
    {
      title: "New Fridge",
      address: "",
      locationType: "",
      fallbackOwnerId: SYSTEM,
    },
    {
      generate: (_input, ownerId) => {
        owner = ownerId;
        return Promise.resolve({ images: [CARD], cover: PROVENANCE });
      },
    },
  );
  assertEquals(owner, SYSTEM);
});
