"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Settings Language Error Boundary
 * Handles errors when loading the settings language route.
 */
export default function SettingsLanguageError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/settings" />;
}
