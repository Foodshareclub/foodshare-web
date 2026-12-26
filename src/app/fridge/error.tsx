"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function FridgeError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="fridge" error={error} reset={reset} />;
}
