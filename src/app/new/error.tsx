"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * New Error Boundary
 * Handles errors when loading the new route.
 */
export default function NewError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
