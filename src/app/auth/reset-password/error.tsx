"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Auth ResetPassword Error Boundary
 * Handles errors when loading the auth resetpassword route.
 */
export default function AuthResetPasswordError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/auth" />;
}
