"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Contact Error Boundary
 * Handles errors when loading the contact route.
 */
export default function ContactError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
