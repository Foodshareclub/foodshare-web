"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Profile Error Boundary
 * Handles errors when loading the profile route.
 */
export default function ProfileError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
