"use client";

import { ProductListingError } from "@/components/listings/ProductListingError";

export default function WantedDetailError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ProductListingError error={error} reset={reset} homeLink="/wanted" />;
}
