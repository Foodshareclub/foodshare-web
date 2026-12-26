import { beforeEach, describe, expect, it, mock } from "bun:test";

const apiPost = mock(async (_endpoint: string, _body: unknown) => ({
  success: true,
  data: { id: 42, post_type: "thing", is_active: true },
}));
const apiPut = mock(async (_endpoint: string, _body: unknown, _query: unknown) => ({
  success: true,
  data: {},
}));
const apiDelete = mock(async (_endpoint: string, _query: unknown) => ({
  success: true,
  data: undefined,
}));
mock.module("@/lib/api/client", () => ({ apiPost, apiPut, apiDelete }));
const { createProductAPI, updateProductAPI, deleteProductAPI } = await import("@/lib/api/products");

// The mocks are shared by the whole file, so each case has to start from an
// empty call list. Without this, the assertions below read a call by its
// position in the file — and the position belongs to whichever case happened
// to run first. The suite passed in one order and failed in another, with a
// different set of failures each time.
beforeEach(() => {
  apiPost.mockClear();
  apiPut.mockClear();
  apiDelete.mockClear();
});

describe("product classification API contract", () => {
  it("preserves omitted coordinates and returns the saved category", async () => {
    const result = await createProductAPI({
      post_name: "A chair",
      post_description: "Wooden chair",
      post_type: "food",
      profile_id: "owner",
      images: [],
      transportation: "Collection",
      condition: "good",
    });
    const sent = apiPost.mock.calls[0][1];
    expect(sent).toMatchObject({
      postType: "food",
      transportation: "Collection",
      condition: "good",
    });
    expect(JSON.parse(JSON.stringify(sent))).not.toHaveProperty("latitude");
    expect(JSON.parse(JSON.stringify(sent))).not.toHaveProperty("longitude");
    expect(result).toEqual({
      success: true,
      data: { id: 42, post_type: "thing", is_active: true },
    });
  });

  it("forwards an explicit manual override", async () => {
    await createProductAPI({
      post_name: "Marmelade",
      post_description: "Homemade jam",
      post_type: "thing",
      category_mode: "manual",
      profile_id: "owner",
      images: [],
      latitude: 0,
      longitude: 0,
    });
    expect(apiPost.mock.calls[0][1]).toMatchObject({
      categoryMode: "manual",
      postType: "thing",
      latitude: 0,
      longitude: 0,
    });
  });

  it("forwards an owner's category correction together with its edit revision", async () => {
    await updateProductAPI(42, { post_type: "thing", version: 3 });
    expect(apiPut.mock.calls[0]).toEqual([
      "api-v1-products",
      expect.objectContaining({ postType: "thing", version: 3 }),
      { id: 42 },
    ]);
  });

  it("forwards food-safety dates and storage notes on createProductAPI and deletes via id", async () => {
    await createProductAPI({
      post_name: "Vegetable Soup",
      post_description: "Fresh homemade soup",
      post_type: "food",
      profile_id: "owner",
      images: ["https://cdn.example.com/posts/soup.jpg"],
      latitude: 38.58,
      longitude: -121.49,
      prepared_at: "2026-12-19",
      use_by: "2026-12-21",
      storage_instructions: "Keep refrigerated",
    });

    expect(apiPost.mock.calls[0][1]).toMatchObject({
      title: "Vegetable Soup",
      postType: "food",
      latitude: 38.58,
      longitude: -121.49,
      preparedAt: "2026-12-19",
      useBy: "2026-12-21",
      storageInstructions: "Keep refrigerated",
    });

    await deleteProductAPI(42);
    expect(apiDelete.mock.calls[0]).toEqual(["api-v1-products", { id: 42 }]);
  });
});
