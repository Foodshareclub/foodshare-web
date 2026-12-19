import { describe, expect, it } from "bun:test";
import { buildListingOGCard, resolveOGLocale } from "@/lib/listings/og-card";

describe("resolveOGLocale", () => {
  it("accepts supported locales", () => {
    expect(resolveOGLocale("fr")).toBe("fr");
    expect(resolveOGLocale("ja")).toBe("ja");
    expect(resolveOGLocale("en")).toBe("en");
  });

  it("falls back to the default locale for anything invalid", () => {
    expect(resolveOGLocale(null)).toBe("en");
    expect(resolveOGLocale(undefined)).toBe("en");
    expect(resolveOGLocale("")).toBe("en");
    expect(resolveOGLocale("xx")).toBe("en");
    expect(resolveOGLocale("fr-FR")).toBe("en");
  });
});

describe("buildListingOGCard", () => {
  it("uses the listing name and description when present", async () => {
    const card = await buildListingOGCard(
      {
        post_name: "Fresh Apples",
        post_description: "From the garden",
        post_type: "food",
        images: ["https://api.foodshare.club/storage/v1/object/public/food-images/apples.jpg"],
      },
      "en",
    );
    expect(card.title).toBe("Fresh Apples");
    expect(card.subtitle).toBe("From the garden");
    expect(card.imageUrl).toBe("https://api.foodshare.club/storage/v1/object/public/food-images/apples.jpg");
  });

  it("falls back to the localized category label for blank names and descriptions", async () => {
    const en = await buildListingOGCard({ post_name: "  ", post_description: "", post_type: "food", images: [] }, "en");
    expect(en.title).toBe("Food");
    expect(en.subtitle).toBe("Food");
    expect(en.imageUrl).toBeUndefined();

    const fr = await buildListingOGCard(
      {
        post_name: "",
        post_description: null as unknown as string,
        post_type: "food",
        images: [],
      },
      "fr",
    );
    expect(fr.title).toBe("Nourriture");

    const ja = await buildListingOGCard(
      {
        post_name: "",
        post_description: undefined as unknown as string,
        post_type: "food",
        images: [],
      },
      "ja",
    );
    expect(ja.title).toBe("食べ物");
  });

  it("maps non-food segments to their own category labels", async () => {
    const card = await buildListingOGCard(
      { post_name: "", post_description: "", post_type: "pantry", images: [] },
      "en",
    );
    expect(card.title).toBe("Pantries");
  });

  it("picks the slot-0 cover only", async () => {
    const card = await buildListingOGCard(
      {
        post_name: "Mixed",
        post_description: "",
        post_type: "thing",
        images: [
          "https://api.foodshare.club/storage/v1/object/public/food-images/a.jpg",
          "https://api.foodshare.club/storage/v1/object/public/food-images/b.jpg",
        ],
      },
      "en",
    );
    expect(card.imageUrl).toBe("https://api.foodshare.club/storage/v1/object/public/food-images/a.jpg");
  });
});
