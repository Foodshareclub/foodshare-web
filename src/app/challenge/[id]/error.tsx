"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Challenge Detail Error Boundary
 * Handles errors when loading the challenge detail route.
 */
export default function ChallengeDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/challenge" />;
}
