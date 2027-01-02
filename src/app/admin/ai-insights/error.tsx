"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin AiInsights Error Boundary
 * Handles errors when loading the admin aiinsights route.
 */
export default function AdminAiInsightsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
