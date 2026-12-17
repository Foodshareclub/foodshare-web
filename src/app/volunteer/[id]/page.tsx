import {
  generateCategoryListingMetadata,
  generateCategoryListingStaticParams,
  renderCategoryListingPage,
} from "@/lib/listings/detail-route";

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateStaticParams() {
  return generateCategoryListingStaticParams("volunteer");
}

export default async function VolunteerDetailPage({ params }: PageProps) {
  const { id } = await params;
  return renderCategoryListingPage({ expectedSegment: "volunteer", idParam: id });
}

export async function generateMetadata({ params }: PageProps) {
  const { id } = await params;
  return generateCategoryListingMetadata({ expectedSegment: "volunteer", idParam: id });
}
