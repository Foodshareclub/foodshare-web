"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Auth ForgotPassword Error Boundary
 * Handles errors when loading the auth forgotpassword route.
 */
export default function AuthForgotPasswordError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/auth" />;
}
