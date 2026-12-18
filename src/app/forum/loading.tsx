import { Skeleton } from "@/components/ui/skeleton";

const FORUM_SKELETON_KEYS = ["a", "b", "c", "d", "e", "f"] as const;

export default function ForumLoading() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-background via-background to-muted/20">
      <div className="container mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-6">
        <Skeleton className="h-10 w-64 rounded-xl" />
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {FORUM_SKELETON_KEYS.map((key) => (
            <Skeleton key={key} className="h-56 w-full rounded-2xl" />
          ))}
        </div>
      </div>
    </div>
  );
}
