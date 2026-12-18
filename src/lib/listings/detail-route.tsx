import { UserActions } from "@/app/food/[id]/UserActions";
import { getCategoryNavMeta } from "@/app/food/[id]/listing-detail-helpers";
import { ProductDetailSkeleton } from "@/components/skeletons/ProductDetailSkeleton";
import { getChallengeById } from "@/lib/data/challenges";
import { getPopularProductIds, getPopularProductIdsByType, getPostRating, getProductById } from "@/lib/data/products";
import {
  buildAggregateRating,
  generateBreadcrumbJsonLd,
  generateProductJsonLd,
  safeJsonLdStringify,
} from "@/lib/jsonld";
import { generatePageMetadata, siteConfig } from "@/lib/metadata";
import type { InitialProductStateType } from "@/types/product.types";
import { type PostDetailSegment, getPostDetailSegment, getProductCanonicalSlug } from "@/utils/categoryMapping";
import type { Metadata } from "next";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { Suspense, cache } from "react";

export type ListingRouteSegment = PostDetailSegment | "product";

const CATEGORY_DB_TYPES: Record<PostDetailSegment, readonly string[]> = {
  food: ["food"],
  thing: ["thing"],
  borrow: ["borrow"],
  wanted: ["wanted"],
  foodbank: ["foodbank"],
  pantry: ["pantry"],
  fridge: ["fridge"],
  organisation: ["business", "organisation"],
  volunteer: ["volunteer"],
  zerowaste: ["zerowaste"],
  vegan: ["vegan"],
};

export function parseListingId(idParam: string): number | null {
  const m = idParam.match(/^(\d+)(?:-|$)/);
  if (!m) return null;
  return Number.parseInt(m[1], 10);
}

/**
 * Deduplicate reads across generateMetadata and the page body while retrying once
 * after a brief backoff on transient errors. Real 404s (`PGRST116`) return `null`
 * from `getProductById`, whereas persistent transport/Supabase errors bubble to
 * the route-scoped `ProductListingError` boundary with a retry button instead of
 * misreporting a live listing as deleted.
 */
const getCachedProduct = cache(async (id: number): Promise<InitialProductStateType | null> => {
  try {
    return await getProductById(id);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 250));
    return getProductById(id);
  }
});

const getCachedRating = cache(async (id: number) => {
  try {
    return await getPostRating(id);
  } catch {
    return null;
  }
});

export async function generateCategoryListingStaticParams(segment: ListingRouteSegment): Promise<{ id: string }[]> {
  const { shouldStubPrerender } = await import("@/lib/build-env");
  if (shouldStubPrerender()) return [{ id: "0" }];

  try {
    const ids =
      segment === "product"
        ? await getPopularProductIds(50)
        : await getPopularProductIdsByType(CATEGORY_DB_TYPES[segment], 25);
    return ids.length > 0 ? ids.map((id) => ({ id: String(id) })) : [{ id: "0" }];
  } catch {
    return [{ id: "0" }];
  }
}

function resolveTargetDetailPath(
  actualSegment: string,
  productId: number,
  idParam: string,
  expectedCanonicalSlug: string,
): string {
  // Challenges and forums don't carry product keyword slugs.
  if (actualSegment === "challenge" || actualSegment === "forum") {
    return `/${actualSegment}/${productId}`;
  }
  const hasSlug = idParam !== String(productId);
  return hasSlug ? `/${actualSegment}/${expectedCanonicalSlug}` : `/${actualSegment}/${productId}`;
}

export async function renderCategoryListingPage({
  expectedSegment,
  idParam,
  searchType,
}: {
  expectedSegment: ListingRouteSegment;
  idParam: string;
  searchType?: string;
}) {
  const productId = parseListingId(idParam);
  if (productId === null || Number.isNaN(productId) || productId <= 0) notFound();

  // Preserve legacy /food/[id]?type=challenge links
  if (searchType === "challenge") {
    const challenge = await getChallengeById(productId).catch(() => null);
    if (!challenge) notFound();
    permanentRedirect(`/challenge/${productId}`);
  }

  const product = await getCachedProduct(productId);
  if (!product) notFound();

  const expected = getProductCanonicalSlug(product);
  const actualSegment = getPostDetailSegment(product.post_type);

  // Legacy /product/[id] or mismatched category path -> redirect to true category URL
  if (expectedSegment === "product") {
    permanentRedirect(resolveTargetDetailPath(actualSegment, productId, idParam, expected));
  }

  if (actualSegment !== expectedSegment) {
    redirect(resolveTargetDetailPath(actualSegment, productId, idParam, expected));
  }

  // Validate keyword slug when one was explicitly supplied in the URL
  const urlSlug = idParam.split("-").slice(1).join("-");
  const expectedSlug = expected.split("-").slice(1).join("-");
  if (urlSlug && urlSlug !== expectedSlug) {
    redirect(`/${actualSegment}/${expected}`);
  }

  const rating = await getCachedRating(productId);
  const aggregateRating = rating ? buildAggregateRating(rating.avg_rating, rating.total_reviews) : null;
  const jsonLd = generateProductJsonLd({
    id: product.id,
    name: product.post_name || "Food Item",
    description: product.post_description || "Available for sharing",
    image: Array.isArray(product.images) ? product.images[0] : undefined,
    category: product.post_type || "Food",
    datePosted: product.created_at,
    location: product.post_stripped_address,
    aggregateRating: aggregateRating || undefined,
    canonicalSlug: expected,
    detailSegment: actualSegment,
  });

  const navMeta = getCategoryNavMeta(product.post_type);
  const breadcrumbJsonLd = generateBreadcrumbJsonLd([
    { name: "Home", url: siteConfig.url },
    { name: "Listings", url: `${siteConfig.url}${navMeta.feedHref}` },
    { name: product.post_name || "Item", url: `${siteConfig.url}/${actualSegment}/${expected}` },
  ]);

  return (
    <>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD needs a raw script tag; safeJsonLdStringify escapes angle brackets and ampersands so a script-tag breakout is impossible
        dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(jsonLd) }}
      />
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD needs a raw script tag; safeJsonLdStringify escapes angle brackets and ampersands so a script-tag breakout is impossible
        dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(breadcrumbJsonLd) }}
      />
      <Suspense fallback={<ProductDetailSkeleton withNavbar={false} />}>
        <UserActions product={product} />
      </Suspense>
    </>
  );
}

export async function generateCategoryListingMetadata({
  expectedSegment,
  idParam,
  searchType,
}: {
  expectedSegment: ListingRouteSegment;
  idParam: string;
  searchType?: string;
}): Promise<Metadata> {
  try {
    const productId = parseListingId(idParam);
    if (productId === null || Number.isNaN(productId) || productId <= 0) {
      return { title: "Not Found" };
    }

    if (searchType === "challenge") {
      return { title: "Redirecting..." };
    }

    const product = await getCachedProduct(productId);
    if (!product) return { title: "Not Found" };

    if (expectedSegment === "product") {
      return { title: "Redirecting..." };
    }

    const title = product.post_name || "Food Item";
    const description =
      typeof product.post_description === "string" && product.post_description.trim()
        ? product.post_description.slice(0, 160)
        : `${product.post_type || "Food"} available for sharing`;
    const slug = getProductCanonicalSlug(product);
    const segment = getPostDetailSegment(product.post_type);

    return generatePageMetadata({
      title,
      description,
      path: `/${segment}/${slug}`,
      keywords: [product.post_type || "food", title.toLowerCase()],
      // Generated cover+title card (locale-aware via ?locale=), not the raw
      // cover photo — see src/app/api/og/listing/[id]/route.ts.
      images: [
        {
          url: `${siteConfig.url}/api/og/listing/${productId}`,
          width: 1200,
          height: 630,
          alt: `${title} - Free on FoodShare`,
          type: "image/png",
        },
      ],
      type: "article",
      article: {
        publishedTime: product.created_at,
        modifiedTime: product.created_at,
        section: product.post_type || "Food",
        tags: [product.post_type || "food"],
      },
    });
  } catch {
    return { title: "FoodShare Listing" };
  }
}
