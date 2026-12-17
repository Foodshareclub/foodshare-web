"use client";

import { ProductListingError } from "@/components/listings/ProductListingError";

export default function OrganisationDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ProductListingError error={error} reset={reset} homeLink="/organisation" />;
}
