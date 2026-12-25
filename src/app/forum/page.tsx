// Direct import: the "@/components/forum" barrel re-exports the editor and
// post-form graphs, which Turbopack keeps in this route's first-load bundle
// (B-3-1). Importing the component file directly keeps unused exports out.
import type { ForumPost } from "@/api/forumAPI";
import { ForumPageClient } from "@/components/forum/ForumPageClient";
import { Skeleton } from "@/components/ui/skeleton";
import { getForumPageData } from "@/lib/data/forum";
import { resolveForumCoverSources } from "@/lib/forum-covers";
import { generateBreadcrumbJsonLd, generateItemListJsonLd, safeJsonLdStringify } from "@/lib/jsonld";
import { generatePageMetadata, siteConfig } from "@/lib/metadata";
import { Suspense } from "react";

export const metadata = generatePageMetadata({
  title: "Community Forum",
  description: "Join the FoodShare community forum to share ideas, ask questions, and connect with other food sharers.",
  keywords: ["forum", "community", "discussion", "food sharing tips"],
  path: "/forum",
});

const FORUM_STAT_SKELETON_KEYS = ["a", "b", "c", "d"] as const;
const FORUM_THREAD_SKELETON_KEYS = ["a", "b", "c", "d", "e", "f"] as const;

function ForumSkeleton() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-background via-background to-muted/20">
      <div className="bg-primary/90 text-white">
        <div className="container mx-auto px-4 py-12">
          <Skeleton className="h-10 w-64 bg-white/20 mb-2" />
          <Skeleton className="h-6 w-96 bg-white/20" />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-8">
            {FORUM_STAT_SKELETON_KEYS.map((k) => (
              <Skeleton key={k} className="h-24 rounded-2xl bg-white/10" />
            ))}
          </div>
        </div>
      </div>
      <div className="container mx-auto px-4 py-8">
        <div className="flex flex-col lg:flex-row gap-8">
          <aside className="w-full lg:w-80 space-y-6">
            <div className="grid grid-cols-2 gap-3">
              <Skeleton className="h-32 rounded-2xl" />
              <Skeleton className="h-32 rounded-2xl" />
            </div>
            <Skeleton className="h-64 rounded-2xl" />
            <Skeleton className="h-48 rounded-2xl" />
          </aside>
          <div className="flex-1">
            <Skeleton className="h-16 rounded-2xl mb-6" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {FORUM_THREAD_SKELETON_KEYS.map((k) => (
                <div key={k} className="rounded-xl overflow-hidden bg-card">
                  <Skeleton className="h-48 w-full" />
                  <div className="p-4 space-y-3">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-6 w-full" />
                    <Skeleton className="h-4 w-3/4" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function toPlainExcerpt(html: string | null | undefined, maxChars = 240): string {
  if (!html) return "";
  const cleaned = html
    .replace(/<[^>]*>/g, " ")
    .replace(/\uFFFD+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(cleaned).slice(0, maxChars).join("");
}

function slimForumPostForClient(post: ForumPost, includeExcerpt = true): ForumPost {
  return {
    ...post,
    forum_post_description: includeExcerpt ? toPlainExcerpt(post.forum_post_description) : "",
  };
}

async function ForumContent() {
  const data = await getForumPageData();
  const breadcrumbJsonLd = generateBreadcrumbJsonLd([
    { name: "Home", url: siteConfig.url },
    { name: "Forum", url: `${siteConfig.url}/forum` },
  ]);
  const itemListJsonLd = generateItemListJsonLd({
    name: "FoodShare Community Forum",
    description: "Community discussions about food sharing, sustainability, and reducing waste.",
    items: data.posts.slice(0, 10).map((post, index) => {
      const cover = resolveForumCoverSources({
        id: post.id,
        slug: post.slug,
        title: post.forum_post_name,
        description: post.forum_post_description,
        postType: post.post_type,
        categorySlug: post.forum_categories?.slug,
        imageUrl: post.forum_post_image,
      });
      const absoluteCoverUrl = cover.primaryUrl.startsWith("/")
        ? `${siteConfig.url}${cover.primaryUrl}`
        : cover.primaryUrl;

      return {
        name: post.forum_post_name || "Forum Post",
        url: `${siteConfig.url}/forum/${post.slug || post.id}`,
        image: absoluteCoverUrl,
        position: index + 1,
      };
    }),
  });
  const clientPosts = data.posts.map((post) => slimForumPostForClient(post, true));
  const clientTrending = data.trendingPosts.map((post) => slimForumPostForClient(post, false));
  const clientRecent = data.recentActivity.map((post) => slimForumPostForClient(post, false));
  return (
    <>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD needs a raw script tag; safeJsonLdStringify escapes angle brackets and ampersands so a script-tag breakout is impossible
        dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(breadcrumbJsonLd) }}
      />
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD needs a raw script tag; safeJsonLdStringify escapes angle brackets and ampersands so a script-tag breakout is impossible
        dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(itemListJsonLd) }}
      />
      <ForumPageClient
        posts={clientPosts}
        categories={data.categories}
        tags={data.tags}
        leaderboard={data.leaderboard}
        trendingPosts={clientTrending}
        recentActivity={clientRecent}
      />
    </>
  );
}

export default function ForumPage() {
  return (
    <Suspense fallback={<ForumSkeleton />}>
      <ForumContent />
    </Suspense>
  );
}
