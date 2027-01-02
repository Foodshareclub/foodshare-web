"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Food New Error Boundary
 * Handles errors when loading the food new route.
 */
export default function FoodNewError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/food" />;
}
