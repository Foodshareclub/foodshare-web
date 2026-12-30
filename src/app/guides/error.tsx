"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Guides Error Boundary
 * Handles errors when loading the guides route.
 */
export default function GuidesError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
