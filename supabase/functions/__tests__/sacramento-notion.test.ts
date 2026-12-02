import { deepStrictEqual, throws } from "node:assert";
import { parseDirectory } from "../api-v1-partner-sacramento-sync/notion.ts";

const siteId = "382bb00f-8f3e-8016-86b3-d3233ff715cc";
const infoId = "383bb00f-8f3e-8001-8798-f33085e14c77";

function snapshot(title: string, description: string, sizeHint = 2) {
  return {
    result: {
      sizeHint,
      reducerResults: { collection_group_results: { blockIds: [infoId, siteId] } },
    },
    recordMap: {
      block: {
        [siteId]: {
          value: {
            properties: {
              title: [[title]],
              KFT_: [[description]],
              "x_=p": [["photo.jpg", [[
                "a",
                "attachment:3fa7bddd-9e2e-418a-be8d-54517a12f138:photo.jpg",
              ]]]],
              "@\\|R": [["‣", [["plc", { address: "1322 F St", lat: 38.58, lon: -121.49 }]]]],
            },
          },
        },
      },
    },
  };
}

Deno.test("Sacramento Notion preview keeps a mixed site in Fridges", () => {
  const rows = parseDirectory(snapshot("1322 F St", "Free fridge with shelving"));
  deepStrictEqual(
    rows.map(({ sourceId, postType, hasPantry, active }) => ({
      sourceId,
      postType,
      hasPantry,
      active,
    })),
    [{ sourceId: siteId, postType: "fridge", hasPantry: true, active: true }],
  );
});

Deno.test("Sacramento Notion preview marks a down pantry as inactive", () => {
  const [row] = parseDirectory(snapshot("(NOTE: This location was down) 1322 F St", "Cabinet"));
  deepStrictEqual([row.postType, row.active], ["pantry", false]);
});

Deno.test("Sacramento Notion preview rejects a partial upstream snapshot", () => {
  throws(() => parseDirectory(snapshot("1322 F St", "Cabinet", 3)), /incomplete snapshot/);
});

Deno.test("Sacramento Notion preview uses the published image proxy", () => {
  const [row] = parseDirectory(snapshot("1322 F St", "Cabinet"));
  const url = new URL(row.sourcePhotoUrl!);
  deepStrictEqual(url.origin, "https://nincompoopery-collective.notion.site");
  deepStrictEqual(url.searchParams.get("id"), siteId);
  deepStrictEqual(
    decodeURIComponent(url.pathname),
    "/image/attachment:3fa7bddd-9e2e-418a-be8d-54517a12f138:photo.jpg",
  );
});
