"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Offline Error Boundary
 * Handles errors when loading the offline route.
 */
export default function OfflineError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
