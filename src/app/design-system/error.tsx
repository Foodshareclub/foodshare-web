"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * DesignSystem Error Boundary
 * Handles errors when loading the designsystem route.
 */
export default function DesignSystemError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
