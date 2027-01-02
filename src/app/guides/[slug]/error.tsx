"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * Guides Detail Error Boundary
 * Handles errors when loading the guides detail route.
 */
export default function GuidesDetailError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/guides" />;
}
