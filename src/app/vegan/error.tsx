"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function VeganError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="vegan" error={error} reset={reset} />;
}
