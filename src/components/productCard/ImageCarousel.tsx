"use client";

import { type CoverCredit } from "@/lib/cover-provenance";
import { isValidImageUrl, normalizeImageUrl } from "@/lib/image";
import { cn } from "@/lib/utils";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import Image from "next/image";
import Link from "next/link";
import { useRef, useState } from "react";
import { CoverCreditLine, FindingPhotoState } from "./CoverStatus";

type ImageCarouselProps = {
  images: string[];
  productUrl: string;
  productId: number;
  postName: string;
  postType: string;
  /** Provenance of a stored reference cover (`posts.metadata.cover`). */
  cover?: CoverCredit | null;
  /** Optional pre-resolved unique cover URL computed for feed deduplication */
  coverUrl?: string;
  /** Whether the card is above the fold and should prioritize LCP image loading */
  priority?: boolean;
};

const STATIC_PLACEHOLDER_URLS = new Set([
  "/placeholders/fridge.jpg",
  "/placeholders/foodbank.jpg",
  "https://api.foodshare.club/storage/v1/object/public/assets/listing-reference/894dde9782bab60c989c760adbcd15be6eb0ad8f65e2969d1a3e1f6c27ee9166/fridge.jpg",
  "https://api.foodshare.club/storage/v1/object/public/assets/listing-reference/90786a0e89ada832fb6dda81264181f822f404f4078709abf1b647ea271d651f/foodbank.jpg",
]);

export function ImageCarousel({
  images,
  productUrl,
  productId,
  postName,
  postType,
  cover,
  coverUrl,
  priority = false,
}: ImageCarouselProps) {
  const t = useTranslations();
  const [activeIndex, setActiveIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [imageErrors, setImageErrors] = useState<Record<string, boolean>>({});
  const [loadedImages, setLoadedImages] = useState<Record<string, boolean>>({});
  // The listing's own stored images always render first. The only thing
  // removed is a URL this browser has already seen fail to load (known dead).
  const validImages = [
    ...new Set(images.filter(isValidImageUrl).map((url) => normalizeImageUrl(url) as string)),
  ].filter((url) => !imageErrors[url] && !STATIC_PLACEHOLDER_URLS.has(url));
  const placeholderLabel =
    postType === "food" || postType === "vegan"
      ? "Community Food"
      : postType === "fridge"
        ? "Community Fridge"
        : postType === "foodbank"
          ? "Food Bank"
          : "Community Item";
  const placeholder = (
    <FindingPhotoState
      label={placeholderLabel}
      postName={postName}
      postType={postType}
      postId={productId}
      resolvedCoverUrl={coverUrl}
    />
  );
  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element || !element.clientWidth) return;
    // RTL scrollLeft is negative. Keep the logical image index positive.
    const index = Math.round(Math.abs(element.scrollLeft) / element.clientWidth);
    setActiveIndex(Math.min(validImages.length - 1, Math.max(0, index)));
  };

  const scrollToIndex = (index: number, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const element = scrollRef.current;
    if (!element) return;
    const direction = getComputedStyle(element).direction === "rtl" ? -1 : 1;
    element.scrollTo({
      left: direction * index * element.clientWidth,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
    setActiveIndex(index);
  };

  if (validImages.length === 0) {
    return (
      <Link
        href={productUrl}
        prefetch={false}
        aria-label={postName}
        className="relative block size-full focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring"
      >
        {placeholder}
      </Link>
    );
  }

  return (
    <div className="group/carousel relative size-full overflow-hidden">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex size-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain scrollbar-none"
      >
        {validImages.map((image, index) => (
          <Link
            key={image}
            href={productUrl}
            prefetch={false}
            aria-label={postName}
            tabIndex={index === activeIndex ? 0 : -1}
            className="relative block size-full shrink-0 snap-center bg-muted focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring"
            onDragStart={(event) => event.preventDefault()}
          >
            {!loadedImages[image] && (
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 glass-shimmer bg-muted/80" />
            )}
            <Image
              className={cn(
                "object-cover transition-all duration-500 ease-out motion-safe:group-hover/card:scale-[1.03] motion-reduce:transition-none",
                // Let the browser paint the eager cover as soon as it decodes.
                // The load event can only update React state after hydration.
                (priority && index === 0) || loadedImages[image] ? "opacity-100" : "opacity-0",
              )}
              style={index === 0 ? { viewTransitionName: `product-hero-${productId}` } : undefined}
              src={image}
              alt={postName}
              fill
              priority={priority && index === 0}
              fetchPriority={priority && index === 0 ? "high" : undefined}
              onLoad={() => setLoadedImages((previous) => ({ ...previous, [image]: true }))}
              onError={() => setImageErrors((previous) => ({ ...previous, [image]: true }))}
              sizes="(min-width: 1880px) 290px, (min-width: 1640px) 330px, (min-width: 1200px) 25vw, (min-width: 950px) 33vw, (min-width: 550px) 50vw, 100vw"
            />
            <CoverCreditLine credit={cover} imageUrl={image} />
          </Link>
        ))}
      </div>

      {validImages.length > 1 && (
        <>
          {/* Airbnb-style Navigation Arrows: centered vertically, circular, revealed on hover */}
          <div className="pointer-events-none absolute inset-x-2.5 top-1/2 z-10 flex -translate-y-1/2 justify-between">
            <button
              type="button"
              className={cn(
                "pointer-events-auto flex size-8 items-center justify-center rounded-full bg-background/90 text-foreground shadow-md backdrop-blur-xs transition-all duration-200 hover:scale-105 hover:bg-background active:scale-95 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-ring",
                activeIndex === 0
                  ? "pointer-events-none opacity-0"
                  : "opacity-0 group-focus-within/carousel:opacity-100 group-hover/carousel:opacity-100 focus-visible:opacity-100",
              )}
              onClick={(event) => scrollToIndex(activeIndex - 1, event)}
              disabled={activeIndex === 0}
              aria-label={`${t("previous")} — ${postName}`}
            >
              <ChevronLeft className="size-4 rtl:rotate-180" />
            </button>
            <button
              type="button"
              className={cn(
                "pointer-events-auto flex size-8 items-center justify-center rounded-full bg-background/90 text-foreground shadow-md backdrop-blur-xs transition-all duration-200 hover:scale-105 hover:bg-background active:scale-95 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-ring",
                activeIndex === validImages.length - 1
                  ? "pointer-events-none opacity-0"
                  : "opacity-0 group-focus-within/carousel:opacity-100 group-hover/carousel:opacity-100 focus-visible:opacity-100",
              )}
              onClick={(event) => scrollToIndex(activeIndex + 1, event)}
              disabled={activeIndex === validImages.length - 1}
              aria-label={`${t("next")} — ${postName}`}
            >
              <ChevronRight className="size-4 rtl:rotate-180" />
            </button>
          </div>

          {/* Airbnb-style Pagination Dots: centered at bottom with accessible touch targets */}
          <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-10 flex items-center justify-center gap-1.5">
            <div className="pointer-events-auto flex items-center gap-1 rounded-full px-2 py-0.5">
              {validImages.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={(event) => scrollToIndex(i, event)}
                  aria-label={`${t("go_to_slide", { defaultMessage: "Slide" })} ${i + 1}`}
                  aria-current={i === activeIndex ? "true" : undefined}
                  className="flex size-6 items-center justify-center rounded-full p-0 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span
                    className={cn(
                      "block rounded-full transition-all duration-200 motion-reduce:transition-none",
                      i === activeIndex
                        ? "size-2 bg-white shadow-xs"
                        : "size-1.5 bg-white/60 shadow-2xs hover:bg-white/90",
                    )}
                  />
                </button>
              ))}
            </div>
            <span className="sr-only" role="status" aria-live="polite">
              {activeIndex + 1} / {validImages.length}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
