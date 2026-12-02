import type { Metadata } from "next";
import CategoryPageContent, { generateCategoryMetadata, type PageProps } from "../food/CategoryPageContent";

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  return generateCategoryMetadata("pantry", props.searchParams);
}

export default async function PantryPage(props: PageProps) {
  return <CategoryPageContent type="pantry" searchParams={props.searchParams} />;
}
