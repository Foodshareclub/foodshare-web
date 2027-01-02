import type { ForumPost } from "@/api/forumAPI";
// Direct imports: the barrel's unused exports drag their client graphs into
// this route's first-load bundle (B-3-1).
import { ForumCategoryBadge } from "@/components/forum/ForumCategoryBadge";
import { ForumCoverImage } from "@/components/forum/ForumCoverImage";
import { ForumTagBadge } from "@/components/forum/ForumTagBadge";
import { RichTextViewer } from "@/components/forum/RichTextViewer";
import { formatDate } from "@/lib/utils";
import { CheckCircle, Clock, Eye, Heart, Lock, Pin } from "lucide-react";

interface Cover {
  primaryUrl: string;
  fallbackUrl: string;
}

export function ThreadArticle({ post, cover }: { post: ForumPost; cover: Cover }) {
  return (
    <article className="mb-8">
      {/* Badges */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        {post.forum_categories && <ForumCategoryBadge category={post.forum_categories} />}
        {post.is_pinned && (
          <span className="bg-amber-500/90 text-white px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1.5">
            <Pin className="w-3 h-3" />
            Pinned
          </span>
        )}
        {post.is_locked && (
          <span className="bg-gray-700/90 text-white px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1.5">
            <Lock className="w-3 h-3" />
            Locked
          </span>
        )}
        {post.best_answer_id && (
          <span className="bg-green-100 text-green-700 px-2.5 py-1 rounded-full text-xs font-semibold flex items-center gap-1">
            <CheckCircle className="w-3.5 h-3.5" />
            Solved
          </span>
        )}
      </div>

      {/* Title */}
      <h1 className="text-3xl font-bold mb-4">{post.forum_post_name}</h1>

      {/* Author & Meta */}
      <div className="flex items-center justify-between flex-wrap gap-4 mb-6 pb-6 border-b border-border">
        <div className="flex items-center gap-3">
          {/* eslint-disable @next/next/no-img-element */}
          {post.profiles?.avatar_url ? (
            <img
              src={post.profiles.avatar_url}
              alt={post.profiles.nickname || "User"}
              className="w-12 h-12 rounded-full object-cover ring-2 ring-white shadow-sm"
            />
          ) : (
            <div className="w-12 h-12 rounded-full bg-gradient-to-br from-green-400 to-emerald-500 flex items-center justify-center ring-2 ring-white shadow-sm">
              <span className="text-lg font-semibold text-white">
                {post.profiles?.nickname?.charAt(0).toUpperCase() || "?"}
              </span>
            </div>
          )}
          {/* eslint-enable @next/next/no-img-element */}
          <div>
            <p className="font-semibold">{post.profiles?.nickname || post.profiles?.first_name || "Anonymous"}</p>
            <p className="text-sm text-muted-foreground flex items-center gap-1">
              <Clock className="w-3 h-3" />
              {formatDate(post.forum_post_created_at, { format: "long" })}
              {post.is_edited && <span className="italic ms-2">(edited)</span>}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4 text-sm text-muted-foreground">
          <span className="flex items-center gap-1">
            <Eye className="w-4 h-4" />
            {post.views_count || 0} views
          </span>
          <span className="flex items-center gap-1">
            <Heart className="w-4 h-4" />
            {post.forum_likes_counter || 0} likes
          </span>
        </div>
      </div>

      {/* Post Cover Image */}
      <ForumCoverImage
        primaryUrl={cover.primaryUrl}
        fallbackUrl={cover.fallbackUrl}
        alt={post.forum_post_name || "Post cover image"}
        priority
        containerClassName="mb-6 rounded-xl max-h-96"
      />

      {/* Post Content */}
      <div className="prose prose-lg dark:prose-invert max-w-none mb-6">
        {post.rich_content &&
        typeof post.rich_content === "object" &&
        Object.keys(post.rich_content as Record<string, unknown>).length > 0 ? (
          <RichTextViewer content={post.rich_content} />
        ) : post.forum_post_description ? (
          <RichTextViewer content={post.forum_post_description} />
        ) : null}
      </div>

      {/* Tags */}
      {post.forum_post_tags && post.forum_post_tags.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-4 border-t border-border">
          {post.forum_post_tags.map((tagRelation) => (
            <ForumTagBadge key={tagRelation.forum_tags.id} tag={tagRelation.forum_tags} />
          ))}
        </div>
      )}
    </article>
  );
}
