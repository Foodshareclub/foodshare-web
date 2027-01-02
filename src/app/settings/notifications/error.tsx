"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Settings Notifications Error Boundary
 * Handles errors when loading the settings notifications route.
 */
export default function SettingsNotificationsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/settings" />;
}
