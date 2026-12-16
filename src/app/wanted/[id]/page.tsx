import {
  generateCategoryListingMetadata,
  generateCategoryListingStaticParams,
  renderCategoryListingPage,
} from "@/lib/listings/detail-route";

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateStaticParams() {
  return generateCategoryListingStaticParams("wanted");
}

export default async function WantedDetailPage({ params }: PageProps) {
  const { id } = await params;
  return renderCategoryListingPage({ expectedSegment: "wanted", idParam: id });
}

export async function generateMetadata({ params }: PageProps) {
  const { id } = await params;
  return generateCategoryListingMetadata({ expectedSegment: "wanted", idParam: id });
}
