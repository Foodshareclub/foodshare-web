"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin ModerationSla Error Boundary
 * Handles errors when loading the admin moderationsla route.
 */
export default function AdminModerationSlaError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
