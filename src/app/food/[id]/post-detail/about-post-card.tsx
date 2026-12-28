"use client";

import { PostTypeBadge } from "@/components/post/PostTypeBadge";
import { Badge } from "@/components/ui/badge";
import type { InitialProductStateType } from "@/types/product.types";
import { useTranslations } from "next-intl";

export function AboutPostCard({ post, className }: { post: InitialProductStateType; className?: string }) {
  const t = useTranslations();

  return (
    <section className={className} aria-labelledby="pd-meta">
      <h2 id="pd-meta" className="mb-3 font-display text-xl font-semibold">
        {t("about_this_listing")}
      </h2>
      <dl className="divide-y divide-border text-sm">
        <div className="flex items-center justify-between py-3">
          <dt className="text-muted-foreground">{t("category")}</dt>
          <dd>
            <PostTypeBadge postType={post.post_type} variant="subtle" size="sm" />
          </dd>
        </div>
        <div className="flex items-center justify-between py-3">
          <dt className="text-muted-foreground">{t("posted")}</dt>
          <dd className="font-medium text-foreground">
            {new Date(post.created_at).toLocaleDateString("en-US", {
              year: "numeric",
              month: "short",
              day: "numeric",
            })}
          </dd>
        </div>
        <div className="flex items-center justify-between py-3">
          <dt className="text-muted-foreground">{t("status")}</dt>
          <dd>
            <Badge variant="outline" className="font-medium">
              {post.is_active ? "Active" : "Inactive"}
            </Badge>
          </dd>
        </div>
      </dl>
    </section>
  );
}
