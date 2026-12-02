import { HomeClient } from "@/app/HomeClient";
import SkeletonCard from "@/components/productCard/SkeletonCard";
import { LISTING_CONTAINER, LISTING_GRID } from "@/components/productCard/listing-layout";
import { getAuthSession } from "@/lib/data/auth";
import { getChallenges } from "@/lib/data/challenges";
import { getNearbyPosts } from "@/lib/data/nearby-posts";
import { getProductsPaginated } from "@/lib/data/products";
import { generateItemListJsonLd, safeJsonLdStringify } from "@/lib/jsonld";
import { getDefaultSearchDistance } from "@/lib/location/default-distance";
import { type RadiusSource, parseExplicitRadiusMeters } from "@/lib/location/search-radius";
import { resolveServerLocation } from "@/lib/location/server-location";
import { categoryMetadata, generatePageMetadata, siteConfig } from "@/lib/metadata";
import { createRequestLogger } from "@/lib/structured-logger";
import { cn } from "@/lib/utils";
import { getProductCanonicalUrl } from "@/utils/categoryMapping";
import type { Metadata } from "next";
import { Suspense } from "react";

const PRODUCTS_PAGE_SKELETON_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] as const;

// Map URL params to categoryMetadata keys
export const categoryKeyMap: Record<string, keyof typeof categoryMetadata> = {
  food: "food",
  thing: "things",
  things: "things",
  borrow: "borrow",
  wanted: "wanted",
  fridge: "fridges",
  fridges: "fridges",
  foodbank: "foodbanks",
  foodbanks: "foodbanks",
  business: "organisations",
  organisation: "organisations",
  organisations: "organisations",
  volunteer: "volunteers",
  volunteers: "volunteers",
  challenge: "challenges",
  challenges: "challenges",
  zerowaste: "zerowaste",
  vegan: "vegan",
};

export interface PageProps {
  searchParams: Promise<{
    type?: string;
    key_word?: string;
    lat?: string;
    lng?: string;
    radius?: string;
    distance?: string;
  }>;
}

export async function generateCategoryMetadata(
  type: string,
  _searchParams: Promise<{ [key: string]: string | string[] | undefined }>,
): Promise<Metadata> {
  const categoryKey = categoryKeyMap[type] || "food";
  const category = categoryMetadata[categoryKey];

  return generatePageMetadata({
    title: category.title,
    description: category.description,
    keywords: category.keywords,
    path: type === "food" ? "/food" : `/${type}`,
  });
}

export default async function CategoryPageContent({ type, searchParams }: { type: string } & PageProps) {
  const logger = await createRequestLogger({ action: "CategoryPageContent", type });
  const params = await searchParams;
  const productType = type;
  const searchTerm = typeof params.key_word === "string" ? params.key_word.trim() : "";

  // Fetch session to check for explicit user profile search radius preference
  const session = await getAuthSession();
  const customProfileRadiusKm = session.user?.profile?.search_radius_km;
  const customProfileRadiusMeters =
    customProfileRadiusKm && customProfileRadiusKm > 0 ? customProfileRadiusKm * 1000 : undefined;

  const canUseNearby = productType !== "challenge" && productType !== "forum";
  const locationParams = canUseNearby
    ? await resolveServerLocation({
        searchParams: params,
        defaultRadius: customProfileRadiusMeters,
      })
    : null;
  // Resolve DB default distance from backend (40 miles for US/imperial, 40 km for metric)
  const dbDistance = await getDefaultSearchDistance(locationParams?.country);
  // A radius chosen by the user (URL or saved profile) is preserved exactly;
  // only a regional default is re-derived when the client later resolves a
  // different country than SSR did.
  const explicitRadiusMeters = parseExplicitRadiusMeters(params.radius);
  const radiusSource: RadiusSource =
    explicitRadiusMeters !== null ? "explicit" : customProfileRadiusMeters ? "profile" : "default";
  const effectiveRadiusMeters =
    explicitRadiusMeters ?? customProfileRadiusMeters ?? locationParams?.radius ?? dbDistance.radiusMeters;

  // If location params provided, fetch nearby posts using PostGIS
  if (locationParams) {
    let initialLoadFailed = false;
    let nearbyResult: Awaited<ReturnType<typeof getNearbyPosts>> = {
      data: [],
      hasMore: false,
      nextCursor: null,
    };
    try {
      // A tab is local within the requested radius. It does not silently widen
      // the search when the radius is empty: that showed listings up to 160 km
      // away under a 5 km setting, which is neither local nor the stated radius.
      nearbyResult = await getNearbyPosts({
        lat: locationParams.lat,
        lng: locationParams.lng,
        radiusMeters: locationParams.radius,
        postType: productType === "challenge" ? null : productType,
        searchTerm,
        limit: 20,
      });
    } catch (error) {
      initialLoadFailed = true;
      logger.error("Failed to fetch nearby posts", error);
    }
    return (
      <Suspense fallback={<ProductsPageSkeleton />}>
        <HomeClient
          key={`${productType}:${searchTerm}:${locationParams.lat}:${locationParams.lng}:${locationParams.radius}:${params.distance}`}
          initialProducts={[]}
          initialLoadFailed={initialLoadFailed}
          searchTerm={searchTerm}
          productType={productType}
          nearbyPosts={nearbyResult.data}
          isLocationFiltered={true}
          radiusMeters={locationParams.radius}
          radiusSource={radiusSource}
          initialHasMore={nearbyResult.hasMore}
          initialNextCursor={nearbyResult.nextCursor}
          initialLocation={{
            latitude: locationParams.lat,
            longitude: locationParams.lng,
            city: locationParams.city,
            country: locationParams.country,
            source: locationParams.source,
            approximate: locationParams.approximate,
          }}
        />
      </Suspense>
    );
  }

  // A listing tab with no resolvable location must not fall back to the global
  // feed. Render the location-scoped shell and let the client resolve location
  // and fetch within the radius; an unresolvable visitor sees the empty state.
  const explicitUnrestricted = params.distance === "any";
  if (canUseNearby && !explicitUnrestricted) {
    return (
      <Suspense fallback={<ProductsPageSkeleton />}>
        <HomeClient
          key={`${productType}:${searchTerm}:no-location`}
          initialProducts={[]}
          initialLoadFailed={false}
          searchTerm={searchTerm}
          productType={productType}
          radiusMeters={effectiveRadiusMeters}
          radiusSource={radiusSource}
          initialHasMore={false}
          initialNextCursor={null}
        />
      </Suspense>
    );
  }

  // Non-location categories (challenge, forum) and an explicit distance=any
  // request keep the paginated feed.
  let initialLoadFailed = false;
  let paginatedResult: Awaited<ReturnType<typeof getProductsPaginated>> = {
    data: [],
    hasMore: false,
    nextCursor: null,
  };
  try {
    if (productType === "challenge") {
      const challengeData = await getChallenges();
      paginatedResult = { data: challengeData, hasMore: false, nextCursor: null };
    } else {
      paginatedResult = await getProductsPaginated(productType, { limit: 20, searchTerm });
    }
  } catch (error) {
    initialLoadFailed = true;
    logger.error("Failed to fetch products", error);
  }

  // Generate ItemList structured data for SEO (first 10 items for rich carousel)
  const categoryKey = categoryKeyMap[productType] || "food";
  const category = categoryMetadata[categoryKey];
  const itemListJsonLd = generateItemListJsonLd({
    name: `${category.title} on FoodShare`,
    description: category.description,
    items: paginatedResult.data.slice(0, 10).map((product, index) => ({
      name: product.post_name || "Item",
      url: getProductCanonicalUrl(product, siteConfig.url),
      image: product.images?.[0],
      position: index + 1,
    })),
  });

  return (
    <>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD needs a raw script tag; safeJsonLdStringify escapes angle brackets and ampersands so a script-tag breakout is impossible
        dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(itemListJsonLd) }}
      />
      <Suspense fallback={<ProductsPageSkeleton />}>
        <HomeClient
          key={`${productType}:${searchTerm}`}
          initialProducts={paginatedResult.data}
          initialLoadFailed={initialLoadFailed}
          searchTerm={searchTerm}
          productType={productType}
          radiusMeters={effectiveRadiusMeters}
          radiusSource={radiusSource}
          initialHasMore={paginatedResult.hasMore}
          initialNextCursor={paginatedResult.nextCursor}
        />
      </Suspense>
    </>
  );
}

export function ProductsPageSkeleton() {
  return (
    <div className="min-h-screen bg-background">
      <div className={cn(LISTING_CONTAINER, "py-6 sm:py-8")}>
        <div className={LISTING_GRID}>
          {PRODUCTS_PAGE_SKELETON_KEYS.map((k) => (
            <SkeletonCard key={k} isLoaded={false} />
          ))}
        </div>
      </div>
    </div>
  );
}
