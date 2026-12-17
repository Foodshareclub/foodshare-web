import {
  generateCategoryListingMetadata,
  generateCategoryListingStaticParams,
  renderCategoryListingPage,
} from "@/lib/listings/detail-route";

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateStaticParams() {
  return generateCategoryListingStaticParams("product");
}

/**
 * Legacy `/product/[id]` route: redirects permanently to the listing's true
 * category detail URL (`/food/[id]`, `/thing/[id]`, `/pantry/[id]`, ...).
 */
export default async function LegacyProductRedirectPage({ params }: PageProps) {
  const { id } = await params;
  return renderCategoryListingPage({ expectedSegment: "product", idParam: id });
}

export async function generateMetadata({ params }: PageProps) {
  const { id } = await params;
  return generateCategoryListingMetadata({ expectedSegment: "product", idParam: id });
}
