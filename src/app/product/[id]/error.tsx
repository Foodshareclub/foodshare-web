"use client";

import { ErrorDisplay } from "@/components/error";
import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

/**
 * Product Listing Detail Error Boundary (route-scoped).
 *
 * Catches errors thrown while rendering /product/[id] so a single listing
 * failure no longer escalates to the root boundary (src/app/error.tsx) and
 * replaces the page with the generic "Oops! Something went wrong" screen —
 * the user-reported 2026-12-11 intermittent bug. The error is scoped here with
 * a retry, and forwarded to Sentry under a distinct module tag so listing
 * errors stay visible and queryable: this boundary catches first, so anything
 * it handles never reaches the root boundary's "RootError" tag.
 */
export default function ProductListingError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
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
      title="Couldn't Load This Listing"
      description="We had trouble loading this listing. This might be a temporary issue — please try again."
      homeLink="/food"
    />
  );
}
