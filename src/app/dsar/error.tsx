"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Dsar Error Boundary
 * Handles errors when loading the dsar route.
 */
export default function DsarError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
