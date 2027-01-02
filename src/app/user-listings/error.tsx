"use client";

import { ErrorDisplay } from "@/components/error";

/**
 * UserListings Error Boundary
 * Handles errors when loading the userlistings route.
 */
export default function UserListingsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorDisplay error={error} reset={reset} variant="default" showDetails={false} homeLink="/" />;
}
