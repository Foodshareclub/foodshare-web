"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Settings Appearance Error Boundary
 * Handles errors when loading the settings appearance route.
 */
export default function SettingsAppearanceError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/settings" />;
}
