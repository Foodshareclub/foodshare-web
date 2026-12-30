"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Guidelines Error Boundary
 * Handles errors when loading the guidelines route.
 */
export default function GuidelinesError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
