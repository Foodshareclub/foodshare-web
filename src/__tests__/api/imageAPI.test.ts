import { afterEach, describe, expect, it, mock } from "bun:test";

mock.module("@/lib/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: "test-jwt" } } }),
    },
  },
}));

import { imageAPI } from "@/api/imageAPI";

describe("imageAPI envelope unwrapping and batch fallback", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("unwraps Edge buildSuccessResponse envelope from uploadImage", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            success: true,
            data: { url: "https://api.foodshare.club/storage/v1/object/public/posts/u/a.jpg", path: "u/a.jpg" },
            metadata: {
              originalSize: 1200,
              finalSize: 600,
              savedBytes: 600,
              savedPercent: 50,
              format: "jpeg",
              processingTime: 12,
            },
          },
          meta: { requestId: "req-1", timestamp: "2026-12-19T00:00:00Z", responseTime: 12 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await imageAPI.uploadImage(new File(["x"], "a.jpg", { type: "image/jpeg" }), { bucket: "posts" });
    expect(result.error).toBeNull();
    expect(result.data?.data.url).toBe("https://api.foodshare.club/storage/v1/object/public/posts/u/a.jpg");
  });

  it("falls back to sequential uploadImage when /batch returns empty or failed results", async () => {
    let calls = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      calls++;
      const target = String(url);
      if (target.endsWith("/batch")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              success: false,
              results: [],
              summary: { total: 1, succeeded: 0, failed: 1, totalSavedBytes: 0, processingTime: 5 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            success: true,
            data: { url: "https://api.foodshare.club/storage/v1/object/public/posts/u/b.jpg", path: "u/b.jpg" },
            metadata: {
              originalSize: 900,
              finalSize: 450,
              savedBytes: 450,
              savedPercent: 50,
              format: "jpeg",
              processingTime: 8,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const batch = await imageAPI.uploadBatch([new File(["x"], "b.jpg", { type: "image/jpeg" })], { bucket: "posts" });
    expect(calls).toBe(2);
    expect(batch.error).toBeNull();
    expect(batch.data?.results).toHaveLength(1);
    expect(batch.data?.results[0].data.url).toBe("https://api.foodshare.club/storage/v1/object/public/posts/u/b.jpg");
  });

  it("short-circuits without hitting /batch when files array is empty", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("{}", { status: 500 });
    }) as unknown as typeof fetch;

    const empty = await imageAPI.uploadBatch([], { bucket: "posts" });
    expect(calls).toBe(0);
    expect(empty.error).toBeNull();
    expect(empty.data?.results).toEqual([]);
  });
});
