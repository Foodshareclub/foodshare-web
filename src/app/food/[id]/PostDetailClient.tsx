"use client";

import { LISTING_CONTAINER } from "@/components/productCard/listing-layout";
import { Button } from "@/components/ui/button";
import type { AuthUser } from "@/lib/data/auth";
import { cn } from "@/lib/utils";
import type { InitialProductStateType } from "@/types/product.types";
import { getProductDetailUrl } from "@/utils/categoryMapping";
import { ArrowLeft, MapPin } from "lucide-react";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Component, type ReactNode } from "react";
import { PostDetailContent } from "./PostDetailContent";
import { DETAIL_LABELS, getCategoryNavMeta } from "./listing-detail-helpers";

class MapErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { hasError: boolean }> {
  override state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override componentDidCatch() {}

  override render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

// Dynamically import Leaflet (requires client-side rendering)
const Leaflet = dynamic(() => import("@/components/leaflet/Leaflet"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse bg-muted motion-reduce:animate-none" aria-hidden="true" />,
});

interface PostDetailClientProps {
  post: InitialProductStateType | null;
  user: AuthUser | null;
  isAdmin?: boolean;
}

/**
 * PostDetailClient - Standalone editorial listing detail page shell with
 * semantic breadcrumbs, same-tab navigation, and embedded Leaflet map.
 */
export function PostDetailClient({ post, user, isAdmin = false }: PostDetailClientProps) {
  const t = useTranslations();
  const router = useRouter();

  if (!post) {
    return (
      <div className="min-h-screen bg-background">
        <div className="container mx-auto px-4 py-16">
          <div className="mx-auto max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-sm sm:p-12">
            <div className="mb-6 text-6xl" aria-hidden="true">
              📭
            </div>
            <h2 className="mb-3 font-display text-xl font-semibold text-foreground sm:text-2xl [text-wrap:balance]">
              {t("product_not_found")}
            </h2>
            <p className="mb-8 text-sm text-muted-foreground sm:text-base [text-wrap:pretty]">
              This listing may have been removed or is no longer available.
            </p>
            <Button onClick={() => router.push("/food")} variant="brand" size="xl">
              {t("browse_products")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const categoryMeta = getCategoryNavMeta(post.post_type);
  const handleBack = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
      return;
    }
    router.push(categoryMeta.feedHref);
  };

  return (
    <div className="min-h-screen bg-background">
      <div className={cn(LISTING_CONTAINER, "max-w-[1160px] px-4 pt-4 pb-28 sm:px-6 sm:pt-6 lg:px-8 lg:pb-12")}>
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 sm:pb-5">
          <Button
            type="button"
            onClick={handleBack}
            variant="ghost"
            className="-ms-3 h-11 gap-2 rounded-full px-3.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
            <span className="text-sm font-medium">{t("back")}</span>
          </Button>

          <nav aria-label={DETAIL_LABELS.breadcrumbsLabel} className="breadcrumb min-w-0">
            <ol className="flex flex-wrap items-center text-sm text-muted-foreground">
              <li>
                <Link
                  href="/food"
                  className="rounded-xs underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {DETAIL_LABELS.brandName}
                </Link>
              </li>
              <li>
                <Link
                  href={categoryMeta.feedHref}
                  className="rounded-xs underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {t(categoryMeta.categoryKey)}
                </Link>
              </li>
              <li className="min-w-0">
                <Link
                  href={getProductDetailUrl(post.post_type, post.id)}
                  aria-current="page"
                  className="rounded-xs font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {post.post_name}
                </Link>
              </li>
            </ol>
          </nav>
        </div>

        <PostDetailContent
          post={post}
          user={user}
          isAdmin={isAdmin}
          locationSlot={
            <MapErrorBoundary
              fallback={
                <div className="flex h-full min-h-[340px] flex-col items-center justify-center gap-3 bg-muted p-6 text-center">
                  <MapPin className="size-8 text-muted-foreground" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">{DETAIL_LABELS.mapEmptyTitle}</p>
                    <p className="text-xs text-muted-foreground">{DETAIL_LABELS.mapEmptyDescription}</p>
                  </div>
                </div>
              }
            >
              <Leaflet product={post} />
            </MapErrorBoundary>
          }
        />
      </div>
    </div>
  );
}

export default PostDetailClient;
