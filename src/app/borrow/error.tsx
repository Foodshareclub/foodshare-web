"use client";

import { CategoryRouteError } from "@/components/listings/CategoryRouteError";

export default function BorrowError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <CategoryRouteError categoryKey="borrow" error={error} reset={reset} />;
}
