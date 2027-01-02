"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin Users Error Boundary
 * Handles errors when loading the admin users route.
 */
export default function AdminUsersError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
