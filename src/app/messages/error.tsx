"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Messages Error Boundary
 * Handles errors when loading the messages route.
 */
export default function MessagesError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
