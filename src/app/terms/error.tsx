"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Terms Error Boundary
 * Handles errors when loading the terms route.
 */
export default function TermsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
