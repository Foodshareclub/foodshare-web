"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin AiInsights Repos Error Boundary
 * Handles errors when loading the admin aiinsights repos route.
 */
export default function AdminAiInsightsReposError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
