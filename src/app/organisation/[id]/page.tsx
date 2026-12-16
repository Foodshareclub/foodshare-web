import {
  generateCategoryListingMetadata,
  generateCategoryListingStaticParams,
  renderCategoryListingPage,
} from "@/lib/listings/detail-route";

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateStaticParams() {
  return generateCategoryListingStaticParams("organisation");
}

export default async function OrganisationDetailPage({ params }: PageProps) {
  const { id } = await params;
  return renderCategoryListingPage({ expectedSegment: "organisation", idParam: id });
}

export async function generateMetadata({ params }: PageProps) {
  const { id } = await params;
  return generateCategoryListingMetadata({ expectedSegment: "organisation", idParam: id });
}
