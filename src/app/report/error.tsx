"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Report Error Boundary
 * Handles errors when loading the report route.
 */
export default function ReportError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
