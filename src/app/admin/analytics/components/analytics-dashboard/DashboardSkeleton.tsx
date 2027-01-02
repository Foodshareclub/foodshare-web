"use client";

const DASHBOARD_SKELETON_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4"] as const;

export function DashboardSkeleton() {
  return (
    <div className="space-y-8 animate-pulse">
      <div className="h-24 bg-muted/30 rounded-xl" />
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {DASHBOARD_SKELETON_KEYS.map((skeletonKey) => (
          <div key={skeletonKey} className="h-32 bg-muted/30 rounded-xl" />
        ))}
      </div>
      <div className="h-[350px] bg-muted/30 rounded-xl" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="h-[350px] bg-muted/30 rounded-xl" />
        <div className="h-[350px] bg-muted/30 rounded-xl" />
      </div>
    </div>
  );
}
