"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function ZeroWasteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="zerowaste" error={error} reset={reset} />;
}
