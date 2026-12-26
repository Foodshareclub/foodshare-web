import { describe, expect, it } from "bun:test";
import {
  dbToUrlType,
  getPostDetailSegment,
  getProductCanonicalUrl,
  getProductDetailUrl,
  urlToDbType,
} from "@/utils/categoryMapping";

/**
 * The detail-URL contract for internal navigation.
 *
 * Every post-backed category renders directly at its singular category path
 * (`/food/4`, `/thing/123`, `/pantry/2046`, `/organisation/9`, ...).
 * Plural aliases (`/things/123`) and legacy `/product/4` links redirect
 * cleanly to the singular category URL, while internal links emit the exact
 * destination URL so navigation completes in one hop with no redirect.
 */
describe("getProductDetailUrl", () => {
  it("targets each category's singular detail route", () => {
    expect(getProductDetailUrl("food", 4)).toBe("/food/4");
    expect(getProductDetailUrl("thing", 42)).toBe("/thing/42");
    expect(getProductDetailUrl("things", 42)).toBe("/thing/42");
    expect(getProductDetailUrl("borrow", 42)).toBe("/borrow/42");
    expect(getProductDetailUrl("wanted", 42)).toBe("/wanted/42");
    expect(getProductDetailUrl("foodbank", 42)).toBe("/foodbank/42");
    expect(getProductDetailUrl("foodBank", 42)).toBe("/foodbank/42");
    expect(getProductDetailUrl("pantry", 42)).toBe("/pantry/42");
    expect(getProductDetailUrl("fridge", 42)).toBe("/fridge/42");
    expect(getProductDetailUrl("business", 42)).toBe("/organisation/42");
    expect(getProductDetailUrl("organisation", 42)).toBe("/organisation/42");
    expect(getProductDetailUrl("volunteer", 42)).toBe("/volunteer/42");
    expect(getProductDetailUrl("zerowaste", 42)).toBe("/zerowaste/42");
    expect(getProductDetailUrl("vegan", 42)).toBe("/vegan/42");
    expect(getProductDetailUrl("vegan-food", 42)).toBe("/vegan/42");
  });

  it("is case-insensitive on post_type", () => {
    expect(getProductDetailUrl("Food", 1)).toBe("/food/1");
    expect(getProductDetailUrl("BUSINESS", 1)).toBe("/organisation/1");
    expect(getProductDetailUrl("THING", 1)).toBe("/thing/1");
  });

  it("treats nullish, empty, and 'all' post_types as food", () => {
    expect(getProductDetailUrl(null, 7)).toBe("/food/7");
    expect(getProductDetailUrl(undefined, 7)).toBe("/food/7");
    expect(getProductDetailUrl("", 7)).toBe("/food/7");
    expect(getProductDetailUrl("all", 7)).toBe("/food/7");
  });

  it("keeps challenges and forums on their own routes", () => {
    expect(getProductDetailUrl("challenge", 42)).toBe("/challenge/42");
    expect(getProductDetailUrl("challenges", 42)).toBe("/challenge/42");
    expect(getProductDetailUrl("forum", 42)).toBe("/forum/42");
  });

  it("emits no URL that next.config.ts redirects away", () => {
    const redirectedPrefixes = [
      "/listing",
      "/products",
      "/things",
      "/foodbanks",
      "/pantries",
      "/fridges",
      "/organisations",
      "/business",
      "/volunteers",
    ];

    for (const postType of [
      "food",
      "thing",
      "borrow",
      "wanted",
      "foodbank",
      "pantry",
      "fridge",
      "business",
      "volunteer",
      "zerowaste",
      "vegan",
      "challenge",
    ]) {
      const url = getProductDetailUrl(postType, 1);
      const prefix = `/${url.split("/")[1]}`;
      expect(redirectedPrefixes).not.toContain(prefix);
    }
  });

  it("accepts string ids", () => {
    expect(getProductDetailUrl("thing", "123")).toBe("/thing/123");
  });

  it("builds category-prefixed canonical URLs for SEO and sitemaps", () => {
    expect(getPostDetailSegment("business")).toBe("organisation");
    expect(
      getProductCanonicalUrl(
        { id: 4, post_type: "food", post_slug: "apples", post_name: "Apples" },
        "https://foodshare.club",
      ),
    ).toBe("https://foodshare.club/food/4-apples");
    expect(
      getProductCanonicalUrl({ id: 9, post_type: "thing", post_name: "Cast Iron Pan" }, "https://foodshare.club/"),
    ).toBe("https://foodshare.club/thing/9-cast-iron-pan");
  });
});

describe("url slug <-> post_type mapping", () => {
  it("maps plural URL slugs to singular column values", () => {
    expect(urlToDbType("things")).toBe("thing");
    expect(urlToDbType("foodbanks")).toBe("foodbank");
    expect(urlToDbType("pantries")).toBe("pantry");
    expect(urlToDbType("fridges")).toBe("fridge");
    expect(urlToDbType("organisations")).toBe("business");
    expect(urlToDbType("volunteers")).toBe("volunteer");
  });

  it("accepts both singular and plural forms", () => {
    expect(urlToDbType("thing")).toBe("thing");
    expect(urlToDbType("fridge")).toBe("fridge");
  });

  it("is case-insensitive", () => {
    expect(urlToDbType("Things")).toBe("thing");
    expect(urlToDbType("ORGANISATIONS")).toBe("business");
  });

  it("passes through unknown types unchanged rather than returning empty", () => {
    // A typo'd category must not silently become "no filter".
    expect(urlToDbType("sometypo")).toBe("sometypo");
  });

  it("round-trips db -> url -> db", () => {
    for (const dbType of ["thing", "foodbank", "pantry", "fridge", "business", "volunteer", "zerowaste", "vegan"]) {
      expect(urlToDbType(dbToUrlType(dbType))).toBe(dbType);
    }
  });
});
