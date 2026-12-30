"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Settings LoginAndSecurity Error Boundary
 * Handles errors when loading the settings loginandsecurity route.
 */
export default function SettingsLoginAndSecurityError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/settings" />;
}
