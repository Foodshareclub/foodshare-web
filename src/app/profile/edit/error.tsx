"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Profile Edit Error Boundary
 * Handles errors when loading the profile edit route.
 */
export default function ProfileEditError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/profile" />;
}
