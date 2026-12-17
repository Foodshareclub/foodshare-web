"use client";

import { ErrorDisplay } from "@/components/error";
import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

const LISTING_ERROR_TITLE = "Couldn't Load This Listing";
const LISTING_ERROR_DESCRIPTION =
  "We had trouble loading this listing. This might be a temporary issue — please try again.";

interface ProductListingErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
  homeLink?: string;
}

/**
 * Shared route-scoped error boundary for listing detail pages.
 * Keeps single-listing failures isolated from the root error screen and reports
 * under the ProductListingError Sentry tag.
 */
export function ProductListingError({ error, reset, homeLink = "/food" }: ProductListingErrorProps) {
  useEffect(() => {
    Sentry.captureException(error, {
      tags: { module: "ProductListingError" },
      extra: { digest: error.digest },
    });
  }, [error]);

  return (
    <ErrorDisplay
      error={error}
      reset={reset}
      variant="default"
      title={LISTING_ERROR_TITLE}
      description={LISTING_ERROR_DESCRIPTION}
      homeLink={homeLink}
    />
  );
}
