import { LiquidityDashboard } from "@/app/admin/liquidity/LiquidityDashboard";
import { getMarketplaceLiquidityWeekly } from "@/lib/data/marketplace-liquidity";
import { Skeleton } from "@/components/ui/skeleton";
import { connection } from "next/server";
import { Suspense } from "react";

async function LiquidityContent() {
  await connection();
  const result = await getMarketplaceLiquidityWeekly();

  if (result.status === "error") {
    return (
      <div className="space-y-4" role="alert">
        <h1 className="text-2xl font-bold text-foreground">Marketplace liquidity</h1>
        <div className="rounded-lg border border-destructive/50 bg-card p-6">
          <h2 className="font-semibold">Could not load liquidity cohorts</h2>
          <p className="text-sm text-muted-foreground mt-1">{result.message}</p>
          <p className="text-sm text-muted-foreground mt-1">
            No values are shown while the query fails — an error is not zero activity.
          </p>
          <a className="inline-block mt-3 underline" href="/admin/liquidity">
            Try again
          </a>
        </div>
      </div>
    );
  }

  return <LiquidityDashboard rows={result.rows} referenceDate={result.referenceDate} />;
}

function LiquiditySkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-20 w-full rounded-lg" />
      <Skeleton className="h-80 w-full rounded-lg" />
      <Skeleton className="h-80 w-full rounded-lg" />
    </div>
  );
}

export default function AdminLiquidityPage() {
  return (
    <Suspense fallback={<LiquiditySkeleton />}>
      <LiquidityContent />
    </Suspense>
  );
}
