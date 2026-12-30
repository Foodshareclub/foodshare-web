"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin Moderation Error Boundary
 * Handles errors when loading the admin moderation route.
 */
export default function AdminModerationError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
