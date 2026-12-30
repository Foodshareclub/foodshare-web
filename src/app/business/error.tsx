"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Business Error Boundary
 * Handles errors when loading the business route.
 */
export default function BusinessError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
