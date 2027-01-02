"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Admin Crm Error Boundary
 * Handles errors when loading the admin crm route.
 */
export default function AdminCrmError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="admin" showDetails={false} homeLink="/admin" />;
}
