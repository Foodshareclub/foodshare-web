"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Appeal Error Boundary
 * Handles errors when loading the appeal route.
 */
export default function AppealError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
