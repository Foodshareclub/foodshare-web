import { getUser } from "@/app/actions/auth";
import {
  getListingModerationNotices,
  indexNoticesByPost,
} from "@/lib/data/moderation-notices";
import { getUserProducts } from "@/lib/data/products";
import { generateNoIndexMetadata } from "@/lib/metadata";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { MyPostsClient } from "./MyPostsClient";
import { MyPostsSkeleton } from "./MyPostsSkeleton";

export const metadata = generateNoIndexMetadata(
  "My Posts",
  "Manage your food sharing posts - create, edit, and delete your listings",
);

/**
 * My Posts Page - Server Component
 * Full post management system for authenticated users
 */
export default async function MyPostsPage() {
  const user = await getUser();

  if (!user) {
    redirect("/auth/login?from=/my-posts");
  }

  const posts = await getUserProducts(user.id);

  // DSA Art. 17 / AI-Act Art. 50 transparency notices (t_9a2157dc): the
  // owner's own restricted listings render the statement bundle + human-review
  // appeal path. Owner-scoped inside the RPC; degrades to no notice on error.
  const inactiveIds = posts.filter((p) => !p.is_active).map((p) => p.id);
  const notices = indexNoticesByPost(
    await getListingModerationNotices(inactiveIds),
  );

  return (
    <Suspense fallback={<MyPostsSkeleton />}>
      <MyPostsClient posts={posts} notices={notices} />
    </Suspense>
  );
}
