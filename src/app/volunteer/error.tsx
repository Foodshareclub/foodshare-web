"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function VolunteerError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="volunteer" error={error} reset={reset} />;
}
