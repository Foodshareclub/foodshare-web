"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Foodlytics Error Boundary
 * Handles errors when loading the foodlytics route.
 */
export default function FoodlyticsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
