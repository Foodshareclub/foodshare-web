"use client";

import { cn } from "@/lib/utils";
import { isValidImageUrl } from "@/lib/image";
import { distanceMetersBetween, formatShortDistance } from "@/lib/location/search-radius";
import { resolveRealisticCover } from "@/lib/realistic-covers";
import { useUIStore } from "@/store/zustand/useUIStore";
import { type InitialProductStateType, getCoordinates } from "@/types/product.types";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { ProductCard } from "./ProductCard";
import SkeletonCard from "./SkeletonCard";
import { LISTING_CONTAINER, LISTING_GRID } from "./listing-layout";

interface ProductGridProps {
  products: InitialProductStateType[];
  isLoading?: boolean;
  /** Callback to load more items (for infinite scroll) */
  onLoadMore?: () => void;
  /** Whether more items are being fetched */
  isFetchingMore?: boolean;
  /** Whether there are more items to load */
  hasMore?: boolean;
}

// Pre-computed skeleton array (module-level constant)
const SKELETON_ITEMS = Array.from({ length: 10 }, (_, i) => i);
const LOADING_MORE_SKELETONS = Array.from({ length: 4 }, (_, i) => i);

/**
 * ProductGrid - Displays products in a responsive grid with infinite scroll
 * Keeps readable card widths, from one column on phones to four on desktop.
 */
export function ProductGrid({
  products,
  isLoading = false,
  onLoadMore,
  isFetchingMore = false,
  hasMore = false,
}: ProductGridProps) {
  const t = useTranslations();
  const locale = useLocale();
  const userLocation = useUIStore((state) => state.userLocation);
  const tabSearch = useUIStore((state) => state.tabSearch);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  // IntersectionObserver for infinite scroll
  useEffect(() => {
    if (!onLoadMore || !hasMore || isFetchingMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          onLoadMore();
        }
      },
      { rootMargin: "200px" }, // Trigger 200px before reaching the end
    );

    const currentRef = loadMoreRef.current;
    if (currentRef) {
      observer.observe(currentRef);
    }

    return () => {
      if (currentRef) {
        observer.unobserve(currentRef);
      }
    };
  }, [onLoadMore, hasMore, isFetchingMore]);

  // Feed-level deduplication: guarantees zero repeated cover images across visible cards
  const coverMap = useMemo(() => {
    const usedUrls = new Set<string>();
    const map = new Map<number, string>();
    for (const product of products) {
      const hasRealPhoto = product.images && product.images.some((url) => isValidImageUrl(url));
      if (!hasRealPhoto) {
        const cover = resolveRealisticCover({
          title: product.post_name,
          postType: product.post_type,
          postId: product.id,
          excludeUrls: Array.from(usedUrls),
        });
        map.set(product.id, cover);
        usedUrls.add(cover);
      }
    }
    return map;
  }, [products]);

  return (
    <div aria-busy={isLoading || isFetchingMore}>
      <h2 className="sr-only">{t("active_listings")}</h2>
      <div className={cn(LISTING_CONTAINER, "py-6 pb-28 sm:py-8 sm:pb-32")}>
        <div className={LISTING_GRID}>
          {isLoading
            ? SKELETON_ITEMS.map((i) => <SkeletonCard key={i} isLoaded={false} />)
            : products.map((product, index) => {
                let distanceLabel: string | undefined;
                if (hydrated && userLocation?.latitude !== undefined && userLocation?.longitude !== undefined) {
                  const coords = getCoordinates(product);
                  if (coords) {
                    const meters = distanceMetersBetween(
                      userLocation.latitude,
                      userLocation.longitude,
                      coords.lat,
                      coords.lng,
                    );
                    distanceLabel = formatShortDistance(meters, {
                      country: tabSearch?.country ?? userLocation.country,
                      locale,
                    });
                  }
                }
                return (
                  <ProductCard
                    product={product}
                    coverUrl={coverMap.get(product.id)}
                    distanceLabel={distanceLabel}
                    index={index}
                    key={product.id}
                  />
                );
              })}

          {/* Loading more skeletons */}
          {isFetchingMore &&
            LOADING_MORE_SKELETONS.map((i) => <SkeletonCard key={`loading-more-${i}`} isLoaded={false} />)}
        </div>
      </div>

      {/* Infinite scroll trigger */}
      {hasMore && !isLoading && <div ref={loadMoreRef} className="h-10" aria-hidden="true" />}
    </div>
  );
}

export default ProductGrid;
