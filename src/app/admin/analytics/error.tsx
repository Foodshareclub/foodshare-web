"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin Analytics Error Boundary
 * Handles errors when loading the admin analytics route.
 */
export default function AdminAnalyticsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
