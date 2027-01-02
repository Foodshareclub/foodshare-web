"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin Reports Error Boundary
 * Handles errors when loading the admin reports route.
 */
export default function AdminReportsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
