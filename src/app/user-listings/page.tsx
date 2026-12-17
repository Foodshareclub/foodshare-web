import { getUser } from "@/app/actions/auth";
import SkeletonCard from "@/components/productCard/SkeletonCard";
import {
  getListingModerationNotices,
  indexNoticesByPost,
} from "@/lib/data/moderation-notices";
import { getUserProducts } from "@/lib/data/products";
import { noIndexMetadata } from "@/lib/metadata";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { UserListingsClient } from "./UserListingsClient";

// Private page - should not be indexed
export const metadata = noIndexMetadata;

/**
 * User Listings Page - Server Component
 * Shows all listings created by the current user
 * Requires authentication
 */
export default async function UserListingsPage() {
  const user = await getUser();

  // Redirect if not authenticated
  if (!user) {
    redirect("/auth/login?from=/user-listings");
  }

  // Fetch user's listings
  const listings = await getUserProducts(user.id);

  // DSA Art. 17 / AI-Act Art. 50 transparency notices (t_9a2157dc): same
  // owner-scoped read as /my-posts; degrades to no notice on error.
  const inactiveIds = listings
    .filter((l) => l.is_active === false)
    .map((l) => l.id);
  const notices = indexNoticesByPost(
    await getListingModerationNotices(inactiveIds),
  );

  return (
    <Suspense fallback={<UserListingsSkeleton />}>
      <UserListingsClient listings={listings} notices={notices} />
    </Suspense>
  );
}

/**
 * Skeleton loader for user listings page
 */
const USER_LISTING_SKELETON_KEYS = [
  "a",
  "b",
  "c",
  "d",
  "e",
  "f",
  "g",
  "h",
] as const;

function UserListingsSkeleton() {
  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background">
      <div className="container mx-auto max-w-6xl pt-24 pb-12 px-4">
        {/* Header skeleton */}
        <div className="mb-8">
          <div className="h-8 w-48 bg-muted animate-pulse motion-reduce:animate-none rounded mb-2" />
          <div className="h-4 w-64 bg-muted animate-pulse motion-reduce:animate-none rounded" />
        </div>

        {/* Grid skeleton */}
        <div className="grid gap-6 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {USER_LISTING_SKELETON_KEYS.map((k) => (
            <SkeletonCard key={k} isLoaded={false} />
          ))}
        </div>
      </div>
    </div>
  );
}
