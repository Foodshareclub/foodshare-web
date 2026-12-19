import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useImageUpload } from "@/components/modals/publish-listing/hooks/useImageUpload";

const jpeg = (name: string, sizeBytes = 16): File =>
  new File([new Uint8Array(sizeBytes)], name, { type: "image/jpeg" });

describe("useImageUpload.replaceCover", () => {
  test("new photo takes slot 0 and drops the previous cover", async () => {
    const { result } = renderHook(() => useImageUpload());
    act(() => {
      result.current.initializeFromProduct(["https://cdn/cover.jpg", "https://cdn/second.jpg"]);
    });
    expect(result.current.images).toHaveLength(2);

    await act(async () => {
      await result.current.replaceCover(jpeg("new-cover.jpg"));
    });

    const images = result.current.images;
    expect(images).toHaveLength(2);
    expect(images[0].isExisting).toBeFalsy();
    expect(images[0].file?.name).toBe("new-cover.jpg");
    expect(images[1].url).toBe("https://cdn/second.jpg");
  });

  test("replaces the only cover in place", async () => {
    const { result } = renderHook(() => useImageUpload());
    act(() => {
      result.current.initializeFromProduct(["https://cdn/cover.jpg"]);
    });

    await act(async () => {
      await result.current.replaceCover(jpeg("only-new.jpg"));
    });

    expect(result.current.images).toHaveLength(1);
    expect(result.current.images[0].isExisting).toBeFalsy();
  });

  test("works from an empty list", async () => {
    const { result } = renderHook(() => useImageUpload());

    await act(async () => {
      await result.current.replaceCover(jpeg("first.jpg"));
    });

    expect(result.current.images).toHaveLength(1);
    expect(result.current.images[0].file?.name).toBe("first.jpg");
  });

  test("oversized file is rejected without touching images", async () => {
    const { result } = renderHook(() => useImageUpload());
    act(() => {
      result.current.initializeFromProduct(["https://cdn/cover.jpg"]);
    });

    await act(async () => {
      await result.current.replaceCover(jpeg("huge.jpg", 11 * 1024 * 1024));
    });

    expect(result.current.imageError).toContain("exceeds");
    expect(result.current.images).toHaveLength(1);
    expect(result.current.images[0].url).toBe("https://cdn/cover.jpg");
  });

  test("enforces MAX_IMAGES = 3 cap matching backend validation", async () => {
    const { result } = renderHook(() => useImageUpload());
    act(() => {
      result.current.initializeFromProduct(["https://cdn/1.jpg", "https://cdn/2.jpg", "https://cdn/3.jpg"]);
    });
    expect(result.current.images).toHaveLength(3);

    await act(async () => {
      await result.current.addImage(jpeg("fourth.jpg"));
    });

    expect(result.current.images).toHaveLength(3);
    expect(result.current.imageError).toBe("Maximum 3 images allowed");
  });
});
