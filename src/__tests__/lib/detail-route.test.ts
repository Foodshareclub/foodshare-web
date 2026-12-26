import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { InitialProductStateType } from "@/types/product.types";

const mockRedirect = mock((path: string) => {
  throw new Error(`NEXT_REDIRECT:${path}`);
});
const mockPermanentRedirect = mock((path: string) => {
  throw new Error(`NEXT_PERMANENT_REDIRECT:${path}`);
});
const mockNotFound = mock(() => {
  throw new Error("NEXT_NOT_FOUND");
});

const mockGetProductById = mock(async (_id: number): Promise<InitialProductStateType | null> => null);
const mockGetPostRating = mock(async () => ({
  avg_rating: null,
  total_reviews: 0,
  five_star: 0,
  four_star: 0,
}));
const mockGetChallengeById = mock(async () => null);

mock.module("next/navigation", () => ({
  redirect: mockRedirect,
  permanentRedirect: mockPermanentRedirect,
  notFound: mockNotFound,
  useRouter: () => ({ push: mock(), back: mock(), replace: mock(), refresh: mock() }),
  usePathname: () => "/food/4",
  useSearchParams: () => new URLSearchParams(),
}));

mock.module("@/app/food/[id]/UserActions", () => ({
  UserActions: () => null,
}));

mock.module("@/lib/data/products", () => ({
  getProductById: mockGetProductById,
  getPostRating: mockGetPostRating,
  getPopularProductIds: mock(async () => []),
  getPopularProductIdsByType: mock(async () => []),
}));

mock.module("@/lib/data/challenges", () => ({
  getChallengeById: mockGetChallengeById,
}));

const { parseListingId, renderCategoryListingPage, generateCategoryListingMetadata } =
  await import("@/lib/listings/detail-route");

function makePost(overrides: Partial<InitialProductStateType> = {}): InitialProductStateType {
  return {
    id: 4,
    post_name: "Apples",
    post_description: "Fresh apples from the garden",
    post_type: "food",
    post_slug: "apples",
    post_address: "Sacramento, CA",
    post_stripped_address: "Sacramento, CA",
    available_hours: "From 10AM to 8PM",
    condition: "good",
    created_at: "2026-12-01T00:00:00Z",
    five_star: null,
    four_star: null,
    images: ["https://api.foodshare.club/storage/v1/object/public/food-images/apples.jpg"],
    is_active: true,
    is_arranged: false,
    location: {} as InitialProductStateType["location"],
    post_like_counter: 0,
    post_views: 59,
    profile_id: "user-1",
    transportation: "",
    ...overrides,
  } as InitialProductStateType;
}

describe("parseListingId", () => {
  it("parses plain numeric IDs and slugged IDs", () => {
    expect(parseListingId("4")).toBe(4);
    expect(parseListingId("4-apples")).toBe(4);
    expect(parseListingId("2046-little-free-pantry")).toBe(2046);
  });

  it("rejects malformed or non-positive IDs", () => {
    expect(parseListingId("abc")).toBeNull();
    expect(parseListingId("4apples")).toBeNull();
    expect(parseListingId("")).toBeNull();
  });
});

describe("renderCategoryListingPage", () => {
  beforeEach(() => {
    mockRedirect.mockClear();
    mockPermanentRedirect.mockClear();
    mockNotFound.mockClear();
    mockGetProductById.mockReset();
    mockGetPostRating.mockReset();
    mockGetPostRating.mockImplementation(async () => ({
      avg_rating: null,
      total_reviews: 0,
      five_star: 0,
      four_star: 0,
    }));
  });

  it("renders /food/4 directly without redirecting when post_type is food", async () => {
    mockGetProductById.mockImplementation(async () => makePost({ id: 4, post_type: "food" }));
    const element = await renderCategoryListingPage({ expectedSegment: "food", idParam: "4" });
    expect(element).toBeDefined();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(mockPermanentRedirect).not.toHaveBeenCalled();
  });

  it("permanently redirects legacy /product/4 to /food/4", async () => {
    mockGetProductById.mockImplementation(async () => makePost({ id: 4, post_type: "food" }));
    await expect(renderCategoryListingPage({ expectedSegment: "product", idParam: "4" })).rejects.toThrow(
      "NEXT_PERMANENT_REDIRECT:/food/4",
    );
  });

  it("permanently redirects legacy /product/42-cast-iron-pan to /thing/42-cast-iron-pan", async () => {
    mockGetProductById.mockImplementation(async () =>
      makePost({ id: 42, post_type: "thing", post_name: "Cast Iron Pan", post_slug: null }),
    );
    await expect(
      renderCategoryListingPage({ expectedSegment: "product", idParam: "42-cast-iron-pan" }),
    ).rejects.toThrow("NEXT_PERMANENT_REDIRECT:/thing/42-cast-iron-pan");
  });

  it("redirects category-mismatched paths to the listing's true category URL", async () => {
    mockGetProductById.mockImplementation(async () =>
      makePost({ id: 2046, post_type: "pantry", post_name: "Corner Pantry", post_slug: "corner-pantry" }),
    );
    await expect(renderCategoryListingPage({ expectedSegment: "food", idParam: "2046" })).rejects.toThrow(
      "NEXT_REDIRECT:/pantry/2046",
    );
  });

  it("retries transient product fetch errors and surfaces persistent outages to the error boundary", async () => {
    let calls = 0;
    mockGetProductById.mockImplementation(async () => {
      calls++;
      if (calls === 1) throw new Error("transient reset");
      return makePost({ id: 4, post_type: "food" });
    });
    const element = await renderCategoryListingPage({ expectedSegment: "food", idParam: "4" });
    expect(element).toBeDefined();
    expect(calls).toBe(2);

    mockGetProductById.mockImplementation(async () => {
      throw new Error("still down");
    });
    await expect(renderCategoryListingPage({ expectedSegment: "food", idParam: "4" })).rejects.toThrow("still down");
  });

  it("survives transient rating fetch failures without throwing to error boundary", async () => {
    mockGetProductById.mockImplementation(async () => makePost({ id: 4, post_type: "food" }));
    mockGetPostRating.mockImplementation(async () => {
      throw new Error("rpc timeout");
    });
    const element = await renderCategoryListingPage({ expectedSegment: "food", idParam: "4" });
    expect(element).toBeDefined();
  });

  it("emits category-prefixed canonical paths in metadata", async () => {
    mockGetProductById.mockImplementation(async () =>
      makePost({ id: 4, post_type: "food", post_name: "Apples", post_slug: "apples" }),
    );
    const metadata = await generateCategoryListingMetadata({ expectedSegment: "food", idParam: "4" });
    expect(metadata.alternates?.canonical).toBe("https://foodshare.club/food/4-apples");
  });
});
