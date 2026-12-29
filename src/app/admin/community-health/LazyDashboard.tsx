"use client";

import { Skeleton } from "@/components/ui/skeleton";
import dynamic from "next/dynamic";
import type { CommunityHealthViewModel } from "@/lib/data/trust-safety";

// Lazy-load CommunityHealthDashboard (includes Recharts ~290KB) — the
// analytics page's exact pattern: dynamic() with ssr:false keeps the heavy
// chunk out of the route's first-load payload (the bundle budget gate counts
// first-load chunks; a server-component dynamic() without ssr:false would
// ship Recharts in the first load and blow the worst-route budget). The
// server page renders this thin wrapper; the dashboard loads client-side.
const CommunityHealthDashboard = dynamic(
  () =>
    import("./components/CommunityHealthDashboard").then((m) => ({
      default: m.CommunityHealthDashboard,
    })),
  {
    ssr: false,
    loading: () => <CommunityHealthLoadingFallback />,
  },
);

function CommunityHealthLoadingFallback() {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {["a", "b", "c", "d", "e"].map((k) => (
          <Skeleton key={k} className="h-24 rounded-xl" />
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {["a", "b", "c", "d"].map((k) => (
          <Skeleton key={k} className="h-80 rounded-lg" />
        ))}
      </div>
    </div>
  );
}

export function CommunityHealthDashboardLazy({ viewModel }: { viewModel: CommunityHealthViewModel }) {
  return <CommunityHealthDashboard viewModel={viewModel} />;
}
