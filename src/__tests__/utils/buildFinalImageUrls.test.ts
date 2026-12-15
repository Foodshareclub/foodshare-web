import { describe, expect, test } from "bun:test";
import type { ImageItem } from "@/components/modals/publish-listing/types";
import { buildFinalImageUrls } from "@/components/modals/publish-listing/utils";

const existing = (id: string, url: string): ImageItem => ({
  id,
  url,
  file: null,
  filePath: "",
  isExisting: true,
});

const uploaded = (id: string, name: string): ImageItem => ({
  id,
  url: `blob:preview-${name}`,
  file: new File(["x"], name, { type: "image/jpeg" }),
  filePath: `uploads/${name}`,
});

describe("buildFinalImageUrls", () => {
  test("replaced cover stays in slot 0", () => {
    const images = [uploaded("n1", "new-cover.jpg"), existing("e2", "https://cdn/second.jpg")];
    const result = buildFinalImageUrls(images, ["https://cdn/new-cover.jpg"]);
    expect(result).toEqual(["https://cdn/new-cover.jpg", "https://cdn/second.jpg"]);
  });

  test("new uploads are not appended after existing images", () => {
    const images = [existing("e1", "https://cdn/first.jpg"), uploaded("n2", "second.jpg")];
    const result = buildFinalImageUrls(images, ["https://cdn/second-uploaded.jpg"]);
    expect(result).toEqual(["https://cdn/first.jpg", "https://cdn/second-uploaded.jpg"]);
  });

  test("interleaved existing and uploaded keep the on-screen order", () => {
    const images = [
      existing("e1", "https://cdn/a.jpg"),
      uploaded("n2", "b.jpg"),
      existing("e3", "https://cdn/c.jpg"),
      uploaded("n4", "d.jpg"),
    ];
    const result = buildFinalImageUrls(images, ["https://cdn/b-up.jpg", "https://cdn/d-up.jpg"]);
    expect(result).toEqual(["https://cdn/a.jpg", "https://cdn/b-up.jpg", "https://cdn/c.jpg", "https://cdn/d-up.jpg"]);
  });

  test("all-existing images pass through unchanged", () => {
    const images = [existing("e1", "https://cdn/a.jpg"), existing("e2", "https://cdn/b.jpg")];
    expect(buildFinalImageUrls(images, [])).toEqual(["https://cdn/a.jpg", "https://cdn/b.jpg"]);
  });

  test("all-uploaded images keep upload order", () => {
    const images = [uploaded("n1", "a.jpg"), uploaded("n2", "b.jpg")];
    const result = buildFinalImageUrls(images, ["https://cdn/a-up.jpg", "https://cdn/b-up.jpg"]);
    expect(result).toEqual(["https://cdn/a-up.jpg", "https://cdn/b-up.jpg"]);
  });

  test("empty images yield an empty list", () => {
    expect(buildFinalImageUrls([], [])).toEqual([]);
  });
});
