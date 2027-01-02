"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin Performance Error Boundary
 * Handles errors when loading the admin performance route.
 */
export default function AdminPerformanceError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
