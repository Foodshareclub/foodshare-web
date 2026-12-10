import { LISTING_CONTAINER } from "@/components/productCard/listing-layout";
import { cn } from "@/lib/utils";
import { NavbarSkeleton } from "./NavbarSkeleton";

interface ProductDetailSkeletonProps {
  className?: string;
  /** The page route already renders the header; the route-level loading state does not. */
  withNavbar?: boolean;
}

/**
 * Product detail page skeleton: breadcrumb bar, title block, photo mosaic,
 * highlights + interactive map placeholder, and sticky action card.
 */
export function ProductDetailSkeleton({ className, withNavbar = true }: ProductDetailSkeletonProps) {
  return (
    <div className={cn("min-h-screen bg-background", className)}>
      {withNavbar && <NavbarSkeleton />}
      <div
        className={cn(
          LISTING_CONTAINER,
          "max-w-[1160px] animate-pulse px-4 pt-4 pb-28 motion-reduce:animate-none sm:px-6 sm:pt-6 lg:px-8 lg:pb-12",
        )}
        aria-hidden="true"
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <div className="h-9 w-24 rounded-full bg-muted" />
          <div className="h-5 w-44 rounded-md bg-muted" />
        </div>
        <div className="mb-5 space-y-3">
          <div className="flex gap-2">
            <div className="h-6 w-24 rounded-full bg-muted" />
            <div className="h-6 w-20 rounded-full bg-muted" />
          </div>
          <div className="h-9 w-2/3 rounded-md bg-muted" />
          <div className="h-4 w-1/2 rounded-md bg-muted" />
        </div>
        <div className="aspect-[4/3] rounded-2xl bg-muted md:h-[420px] md:aspect-auto" />
        <div className="mt-8 grid items-start gap-x-12 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="space-y-8">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {["pickup", "share", "mode"].map((key) => (
                <div key={key} className="h-20 rounded-2xl border border-border/60 bg-muted/60" />
              ))}
            </div>
            <div className="space-y-3 border-t border-border pt-6">
              <div className="h-6 w-36 rounded-md bg-muted" />
              <div className="h-4 rounded-md bg-muted" />
              <div className="h-4 w-4/5 rounded-md bg-muted" />
            </div>
            <div className="space-y-3 border-t border-border pt-6">
              <div className="h-6 w-44 rounded-md bg-muted" />
              <div className="h-[360px] rounded-3xl bg-muted lg:h-[420px]" />
            </div>
          </div>
          <div className="hidden h-72 rounded-2xl border border-border/60 bg-muted/70 lg:block" />
        </div>
      </div>
    </div>
  );
}
