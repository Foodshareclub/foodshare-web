import { deepStrictEqual, rejects } from "node:assert";
import {
  readPublication,
  reviewDirectory,
  snapshotId,
  verifyStagedCovers,
} from "../api-v1-partner-sacramento-sync/publication.ts";

const sourceId = "382bb00f-8f3e-8016-86b3-d3233ff715cc";
const snapshot = "a".repeat(64);
const cover =
  `https://api.foodshare.club/storage/v1/object/public/posts/00000000-0000-0000-0000-000000000001/partner-sacramento/${snapshot}.jpeg`;

Deno.test("publication only accepts the Sacramento storage namespace", () => {
  deepStrictEqual(
    readPublication({ snapshot, covers: { [sourceId]: cover } })?.covers.get(sourceId),
    cover,
  );
  deepStrictEqual(
    readPublication({
      snapshot,
      covers: { [sourceId]: cover.replace("partner-sacramento", "partner-lacf") },
    }),
    null,
  );
});

Deno.test("publication refuses a cover when public readback is an error page", async () => {
  const covers = new Map([[sourceId, cover]]);
  await rejects(
    () =>
      verifyStagedCovers(covers, () =>
        Promise.resolve(
          new Response(null, {
            headers: { "content-type": "text/html" },
          }),
        )),
    /unavailable/,
  );
});

Deno.test("snapshot fingerprints are independent of directory row order", async () => {
  const first = {
    sourceId,
    sourceUrl: "",
    sourcePhotoUrl: null,
    address: "1322 F St",
    description: "",
    latitude: 38.58,
    longitude: -121.49,
    active: true,
    postType: "fridge" as const,
    hasPantry: true,
  };
  const second = { ...first, sourceId: "382bb00f-8f3e-8016-a079-c9a9940b4608" };
  deepStrictEqual(await snapshotId([first, second]), await snapshotId([second, first]));
});

Deno.test("the disputed Lampasas address is held while other active sites can publish", () => {
  const site = {
    sourceId: "382bb00f-8f3e-80ad-a602-d7c55bbff9f7",
    sourceUrl: "",
    sourcePhotoUrl: null,
    address: "928 Lampasas Ave, Sacramento, CA",
    description: "",
    latitude: 38.58,
    longitude: -121.49,
    active: true,
    postType: "pantry" as const,
    hasPantry: true,
  };
  const other = { ...site, sourceId, address: "1322 F St" };
  deepStrictEqual(reviewDirectory([site, other]), {
    publishable: [other],
    held: [{ sourceId: site.sourceId, address: site.address, reason: "address_conflict" }],
  });
});
