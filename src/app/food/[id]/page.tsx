import {
  generateCategoryListingMetadata,
  generateCategoryListingStaticParams,
  renderCategoryListingPage,
} from "@/lib/listings/detail-route";

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ type?: string }>;
}

export async function generateStaticParams() {
  return generateCategoryListingStaticParams("food");
}

/**
 * Canonical food listing detail page (`/food/[id]` or `/food/[id]-[slug]`).
 * Replaces the legacy 308 redirect to `/product/[id]` so listings stay on `/food/...`.
 */
export default async function FoodDetailPage({ params, searchParams }: PageProps) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  return renderCategoryListingPage({ expectedSegment: "food", idParam: id, searchType: search.type });
}

export async function generateMetadata({ params, searchParams }: PageProps) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  return generateCategoryListingMetadata({ expectedSegment: "food", idParam: id, searchType: search.type });
}
