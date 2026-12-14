import { describe, expect, test } from "bun:test";
import {
  IMAGE_DEVICE_SIZES,
  isGeneratedImageUrl,
  isReferenceImageUrl,
  isValidImageUrl,
  normalizeImageUrl,
} from "@/lib/image";

describe("listing image URLs", () => {
  test.each([
    undefined,
    "",
    "AgACAgIAAxkBAAIGEmktUIcHikBGZR4jv5NaStt0PpWdAAKfDGsbB3BxSTg5xb0weBz-AQADAgADeQADNgQ",
    "//firebasestorage.googleapis.com/photo.jpg",
    "/\\untrusted.example/photo.jpg",
    "https://supabase.co.untrusted.example/photo.jpg",
    "https://untrusted.example/photo.jpg",
    "http://api.foodshare.club/photo.jpg",
    "https://user:password@api.foodshare.club/photo.jpg",
  ])("rejects values the image optimizer cannot use: %s", (value) => {
    expect(isValidImageUrl(value)).toBe(false);
    expect(normalizeImageUrl(value)).toBeUndefined();
  });

  test.each([
    "/images/placeholder-food.png",
    "https://project.supabase.co/storage/v1/object/public/posts/photo.jpg",
    "https://account.r2.cloudflarestorage.com/posts/photo.jpg",
    "https://api.foodshare.club/storage/v1/object/public/posts/photo.jpg",
    "https://firebasestorage.googleapis.com/v0/b/legacy/o/photo.jpg?alt=media&token=public-image-token",
  ])("preserves supported listing photos: %s", (value) => {
    expect(isValidImageUrl(value)).toBe(true);
    expect(normalizeImageUrl(value)).toBe(value);
  });

  test("normalizes older host-based photo URLs without treating Telegram IDs as hosts", () => {
    expect(normalizeImageUrl("  firebasestorage.googleapis.com/v0/b/legacy/o/photo.jpg?alt=media  ")).toBe(
      "https://firebasestorage.googleapis.com/v0/b/legacy/o/photo.jpg?alt=media",
    );
  });
});

describe("reference photo provenance namespaces", () => {
  const hash = "a".repeat(64);
  test.each([
    `https://api.foodshare.club/storage/v1/object/public/assets/listing-reference/${hash}/fridge.jpg`,
    `https://api.foodshare.club/storage/v1/object/public/food-images/owner/reference-covers/${hash}.jpeg`,
  ])("identifies backend references: %s", (url) => {
    expect(isReferenceImageUrl(url)).toBe(true);
  });
  test.each([
    undefined,
    "/images/placeholder-food.png",
    `https://api.foodshare.club/storage/v1/object/public/posts/${hash}.jpg`,
    `https://api.foodshare.club/storage/v1/object/public/food-images/owner/${hash}.jpeg`,
    `https://api.foodshare.club.untrusted.example/storage/v1/object/public/assets/listing-reference/${hash}/fridge.jpg`,
    `https://other.foodshare.club/storage/v1/object/public/assets/listing-reference/${hash}/fridge.jpg`,
    `https://api.foodshare.club:8443/storage/v1/object/public/assets/listing-reference/${hash}/fridge.jpg`,
    `https://api.foodshare.club/storage/v1/object/public/posts/photo.jpg?reference-covers=${hash}`,
    `https://user:password@api.foodshare.club/storage/v1/object/public/assets/listing-reference/${hash}/fridge.jpg`,
  ])("does not mislabel ordinary or foreign photos: %s", (url) => {
    expect(isReferenceImageUrl(url)).toBe(false);
  });
});

describe("optimizer width ceiling", () => {
  test("caps delivered widths at 2048: the 3840 tail is gone (t_f3c8fd6f)", () => {
    expect(Math.max(...IMAGE_DEVICE_SIZES)).toBe(2048);
    expect(IMAGE_DEVICE_SIZES).not.toContain(3840);
  });

  test("next.config wires the ceiling into the optimizer", async () => {
    // The config is the only consumer; assert the wiring exists so the
    // constant cannot drift back to Next's default ladder unnoticed.
    const config = await Bun.file(new URL("../../../next.config.ts", import.meta.url)).text();
    expect(config).toContain("deviceSizes: [...IMAGE_DEVICE_SIZES]");
  });
});

describe("generated cover provenance", () => {
  const valid = `https://api.foodshare.club/storage/v1/object/public/food-images/owner/generated-covers/${"a".repeat(64)}.jpeg`;
  test("recognizes only owned generated images", () => {
    expect(isGeneratedImageUrl(valid)).toBe(true);
    expect(isGeneratedImageUrl(valid.replace("generated-covers", "reference-covers"))).toBe(false);
    expect(isGeneratedImageUrl(valid.replace("api.foodshare.club", "untrusted.example"))).toBe(false);
    expect(isGeneratedImageUrl(valid.replace("a".repeat(64), "invalid"))).toBe(false);
    expect(isGeneratedImageUrl("https://api.foodshare.club/photo.jpg?hint=" + valid)).toBe(false);
  });
});
