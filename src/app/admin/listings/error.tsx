"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin Listings Error Boundary
 * Handles errors when loading the admin listings route.
 */
export default function AdminListingsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
