"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function PantryError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="pantries" error={error} reset={reset} />;
}
