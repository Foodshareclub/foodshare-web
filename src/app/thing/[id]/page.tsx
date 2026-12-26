import {
  generateCategoryListingMetadata,
  generateCategoryListingStaticParams,
  renderCategoryListingPage,
} from "@/lib/listings/detail-route";

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateStaticParams() {
  return generateCategoryListingStaticParams("thing");
}

export default async function ThingDetailPage({ params }: PageProps) {
  const { id } = await params;
  return renderCategoryListingPage({ expectedSegment: "thing", idParam: id });
}

export async function generateMetadata({ params }: PageProps) {
  const { id } = await params;
  return generateCategoryListingMetadata({ expectedSegment: "thing", idParam: id });
}
