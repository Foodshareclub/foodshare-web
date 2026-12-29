"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function WantedError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="wanted" error={error} reset={reset} />;
}
