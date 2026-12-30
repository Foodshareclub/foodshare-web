"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Auth Login Error Boundary
 * Handles errors when loading the auth login route.
 */
export default function AuthLoginError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/auth" />;
}
