"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Foodwastelytics Error Boundary
 * Handles errors when loading the foodwastelytics route.
 */
export default function FoodwastelyticsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
