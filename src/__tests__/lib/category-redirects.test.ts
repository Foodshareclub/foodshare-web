import { expect, test } from "bun:test";
import { CATEGORIES } from "@/constants/categories";
import { getRedirectUrl, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import nextConfig from "../../../next.config";

test("category indexes are never captured by detail redirects", async () => {
  for (const category of [...CATEGORIES.map(({ id }) => id), "things", "organisations", "volunteers"]) {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://foodshare.club/${category}?distance=any&key_word=banana`,
      nextConfig: { redirects: nextConfig.redirects },
    });
    expect(getRedirectUrl(response)).toBeNull();
  }
});

test("canonical singular category detail routes render directly without redirect", async () => {
  for (const category of [
    "food",
    "thing",
    "borrow",
    "wanted",
    "fridge",
    "foodbank",
    "pantry",
    "organisation",
    "volunteer",
    "zerowaste",
    "vegan",
  ]) {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://foodshare.club/${category}/123-example?from=search`,
      nextConfig: { redirects: nextConfig.redirects },
    });
    expect(getRedirectUrl(response)).toBeNull();
  }
});

test("plural and alias detail links permanently redirect to singular category routes and retain query params", async () => {
  const aliases = [
    ["things", "thing"],
    ["foodbanks", "foodbank"],
    ["pantries", "pantry"],
    ["fridges", "fridge"],
    ["organisations", "organisation"],
    ["business", "organisation"],
    ["volunteers", "volunteer"],
  ] as const;

  for (const [alias, target] of aliases) {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://foodshare.club/${alias}/123-example?from=search`,
      nextConfig: { redirects: nextConfig.redirects },
    });
    expect(response.status).toBe(308);
    expect(getRedirectUrl(response)).toBe(`https://foodshare.club/${target}/123-example?from=search`);
  }
});

test("legacy listing and products detail links still redirect permanently to /product for lookup", async () => {
  for (const legacy of ["listing", "products"]) {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://foodshare.club/${legacy}/123-example?from=search`,
      nextConfig: { redirects: nextConfig.redirects },
    });
    expect(response.status).toBe(308);
    expect(getRedirectUrl(response)).toBe("https://foodshare.club/product/123-example?from=search");
  }
});
