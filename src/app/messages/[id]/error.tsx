"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Messages Detail Error Boundary
 * Handles errors when loading the messages detail route.
 */
export default function MessagesDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/messages" />;
}
