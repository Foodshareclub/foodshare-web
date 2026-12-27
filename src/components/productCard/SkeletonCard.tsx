import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { LISTING_PHOTO } from "./listing-layout";
/** Matches the final card: same media ratio, a title bar and one meta bar. */
function SkeletonCard({ isLoaded }: { isLoaded: boolean }) {
  const motion = isLoaded ? "animate-none" : "motion-reduce:animate-none";
  return (
    <Card variant="listing" className="flex h-full min-w-0 flex-col gap-0" aria-hidden="true">
      <Skeleton className={cn(LISTING_PHOTO, "rounded-2xl", motion)} />
      <div className="flex flex-1 flex-col gap-1.5 pt-3">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className={cn("h-4 w-3/5", motion)} />
          <Skeleton className={cn("h-3.5 w-10", motion)} />
        </div>
        <Skeleton className={cn("h-3.5 w-4/5", motion)} />
        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
          <Skeleton className={cn("h-3 w-1/3", motion)} />
          <Skeleton className={cn("h-5 w-14 rounded-full", motion)} />
        </div>
      </div>
    </Card>
  );
}
export default SkeletonCard;
