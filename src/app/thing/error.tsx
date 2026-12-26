"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function ThingError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="things" error={error} reset={reset} />;
}
