"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin AiInsights Reviews Error Boundary
 * Handles errors when loading the admin aiinsights reviews route.
 */
export default function AdminAiInsightsReviewsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
