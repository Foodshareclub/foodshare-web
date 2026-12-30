"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Settings PersonalInfo Error Boundary
 * Handles errors when loading the settings personalinfo route.
 */
export default function SettingsPersonalInfoError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/settings" />;
}
