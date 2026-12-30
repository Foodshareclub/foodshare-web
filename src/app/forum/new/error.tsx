"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Forum New Error Boundary
 * Handles errors when loading the forum new route.
 */
export default function ForumNewError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/forum" />;
}
