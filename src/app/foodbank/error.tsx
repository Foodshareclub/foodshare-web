"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function FoodbankError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="foodbank" error={error} reset={reset} />;
}
