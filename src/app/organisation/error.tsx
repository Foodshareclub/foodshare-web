"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function OrganisationError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="organisation" error={error} reset={reset} />;
}
