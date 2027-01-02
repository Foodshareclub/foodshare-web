"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Privacy Error Boundary
 * Handles errors when loading the privacy route.
 */
export default function PrivacyError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
