import type { ForumComment, ForumPost } from "@/api/forumAPI";
// Direct imports: the barrel's unused exports drag their client graphs into
// this route's first-load bundle (B-3-1).
import { RealtimeComments } from "@/components/forum/RealtimeComments";
import { BackButton } from "@/components/navigation/BackButton";
import { ThreadArticle } from "./components/ThreadArticle";
import { Skeleton } from "@/components/ui/skeleton";
import { resolveForumCoverSources } from "@/lib/forum-covers";
import { generateArticleJsonLd, safeJsonLdStringify } from "@/lib/jsonld";
import { siteConfig } from "@/lib/metadata";
import { createClient } from "@/lib/supabase/server";
import { createCachedClient } from "@/lib/supabase/server";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Suspense } from "react";

interface ForumSlugRow {
  slug: string | null;
}

export async function generateStaticParams(): Promise<{ slug: string }[]> {
  // Phase 7: skip live Supabase reads during stubbed CI builds.
  // NOTE (Cache Components): must return >= 1 result; the placeholder slug
  // renders notFound() without network (see getForumPost guard below).
  if (process.env.SKIP_ENV_VALIDATION === "true" || process.env.NEXT_PHASE === "phase-production-build") {
    return [{ slug: "__stub__" }];
  }
  try {
    const supabase = createCachedClient();
    const { data } = await supabase.from("forum").select("slug").order("views_count", { ascending: false }).limit(50);

    const results = ((data ?? []) as ForumSlugRow[]).filter((p) => p.slug).map((p) => ({ slug: p.slug as string }));

    // When using Cache Components, must return at least one result.
    // __stub__ renders notFound() without network (see guard above).
    return results.length > 0 ? results : [{ slug: "__stub__" }];
  } catch {
    // Offline/empty DB fallback — same stub contract as above.
    return [{ slug: "__stub__" }];
  }
}

type PageProps = {
  params: Promise<{ slug: string }>;
};

// Wrapped with cache() to deduplicate calls between generateMetadata and page component
const getForumPost = cache(async (slugOrId: string): Promise<ForumPost | null> => {
  // Build-stub sentinel (see generateStaticParams): short-circuit before any
  // cookies()/network access so hermetic builds stay offline.
  if (slugOrId === "__stub__") return null;

  const supabase = await createClient();

  // Check if it's a numeric ID
  const isNumericId = /^\d+$/.test(slugOrId);

  const query = supabase.from("forum").select(`
      *,
      profiles:profiles_public!forum_profile_id_profiles_fkey (id, nickname, first_name, second_name, avatar_url),
      forum_categories!forum_category_id_fkey (*),
      forum_post_tags (forum_tags (*))
    `);

  const { data, error } = isNumericId
    ? await query.eq("id", Number.parseInt(slugOrId, 10)).single()
    : await query.eq("slug", slugOrId).single();

  if (error || !data) return null;
  return data as ForumPost;
});

async function getInitialComments(forumId: number): Promise<ForumComment[]> {
  const supabase = await createClient();

  const { data } = await supabase
    .from("comments")
    .select(
      "*, profiles:profiles_public!comments_user_id_profiles_fkey (id, nickname, first_name, second_name, avatar_url)",
    )
    .eq("forum_id", forumId)
    .is("parent_id", null)
    .order("is_pinned", { ascending: false })
    .order("is_best_answer", { ascending: false })
    .order("comment_created_at", { ascending: true });

  return (data ?? []) as ForumComment[];
}

function CommentsSkeleton() {
  return (
    <div className="space-y-4">
      {[1, 2, 3].map((i) => (
        <div key={i} className="flex gap-3">
          <Skeleton className="h-10 w-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-16 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

// generateMetadata uses cached getForumPost - no duplicate DB call
export async function generateMetadata({ params }: PageProps) {
  const { slug } = await params;
  const post = await getForumPost(slug);

  if (!post) {
    return { title: "Post Not Found | FoodShare Forum" };
  }

  const title = post.forum_post_name || "Forum Post";
  const description = post.forum_post_description
    ? post.forum_post_description.replace(/<[^>]*>/g, "").slice(0, 160)
    : "Join the discussion on FoodShare Forum";
  const pageUrl = `${siteConfig.url}/forum/${post.slug || post.id}`;
  const cover = resolveForumCoverSources({
    id: post.id,
    slug: post.slug,
    title: post.forum_post_name,
    description: post.forum_post_description,
    postType: post.post_type,
    categorySlug: post.forum_categories?.slug,
    imageUrl: post.forum_post_image,
  });
  const imageUrl = cover.primaryUrl.startsWith("/") ? `${siteConfig.url}${cover.primaryUrl}` : cover.primaryUrl;
  const authorName = post.profiles?.nickname || post.profiles?.first_name || "FoodShare Member";

  return {
    title: `${title} | FoodShare Forum`,
    description,
    alternates: {
      canonical: pageUrl,
    },
    // OpenGraph: Facebook, LinkedIn, WhatsApp - Article type for content
    openGraph: {
      type: "article",
      locale: "en_US",
      url: pageUrl,
      siteName: "FoodShare",
      title,
      description,
      images: [
        {
          url: imageUrl,
          width: 1200,
          height: 630,
          alt: `${title} - FoodShare Forum`,
          type: "image/jpeg",
        },
      ],
      publishedTime: post.forum_post_created_at,
      modifiedTime: post.forum_post_updated_at || undefined,
      authors: [authorName],
      section: "Community",
    },
    // Twitter / X Cards
    twitter: {
      card: "summary_large_image",
      site: "@foodshareapp",
      creator: "@foodshareapp",
      title: `${title} | FoodShare Forum`,
      description,
      images: [
        {
          url: imageUrl,
          alt: `${title} - FoodShare Forum`,
        },
      ],
    },
  };
}

export default async function ForumPostPage({ params }: PageProps) {
  const { slug } = await params;
  const post = await getForumPost(slug);

  if (!post) notFound();

  const initialComments = await getInitialComments(post.id);

  // Generate JSON-LD Article structured data for SEO
  const description = post.forum_post_description
    ? post.forum_post_description.replace(/<[^>]*>/g, "").slice(0, 160)
    : "Join the discussion on FoodShare Forum";

  const cover = resolveForumCoverSources({
    id: post.id,
    slug: post.slug,
    title: post.forum_post_name,
    description: post.forum_post_description,
    postType: post.post_type,
    categorySlug: post.forum_categories?.slug,
    imageUrl: post.forum_post_image,
  });
  const absoluteCoverUrl = cover.primaryUrl.startsWith("/") ? `${siteConfig.url}${cover.primaryUrl}` : cover.primaryUrl;

  const jsonLd = generateArticleJsonLd({
    title: post.forum_post_name || "Forum Post",
    description,
    url: `${siteConfig.url}/forum/${post.slug || post.id}`,
    image: absoluteCoverUrl,
    datePublished: post.forum_post_created_at,
    dateModified: post.forum_post_updated_at || undefined,
    authorName: post.profiles?.nickname || post.profiles?.first_name || "FoodShare Member",
    authorUrl: post.profiles?.id ? `${siteConfig.url}/profile/${post.profiles.id}` : undefined,
  });

  return (
    <>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD needs a raw script tag; safeJsonLdStringify escapes angle brackets and ampersands so a script-tag breakout is impossible
        dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(jsonLd) }}
      />
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <BackButton className="mb-6" label="Back to Forum" />

        {/* Post Header */}
        <ThreadArticle post={post} cover={cover} />

        {/* Comments Section */}
        <section className="pt-8 border-t border-border">
          <Suspense fallback={<CommentsSkeleton />}>
            <RealtimeComments forumId={post.id} postAuthorId={post.profile_id} initialComments={initialComments} />
          </Suspense>
        </section>
      </div>
    </>
  );
}
