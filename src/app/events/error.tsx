"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Events Error Boundary
 * Handles errors when loading the events route.
 */
export default function EventsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
