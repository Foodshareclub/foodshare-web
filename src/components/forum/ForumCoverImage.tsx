"use client";

import { cn } from "@/lib/utils";
import { useState } from "react";

interface ForumCoverImageProps {
  primaryUrl: string;
  fallbackUrl: string;
  alt: string;
  priority?: boolean;
  className?: string;
  containerClassName?: string;
}

/**
 * Resilient editorial cover image for forum posts.
 * Shows a shimmer skeleton until decoded (except priority LCP covers, which
 * render immediately at opacity-100) and falls back to a local context-matched
 * cover if the remote image fails (e.g., 402/404 or offline).
 */
export function ForumCoverImage({
  primaryUrl,
  fallbackUrl,
  alt,
  priority = false,
  className,
  containerClassName,
}: ForumCoverImageProps) {
  const [failedPrimaryUrl, setFailedPrimaryUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  const src = failedPrimaryUrl === primaryUrl ? fallbackUrl : primaryUrl;
  // Priority (above-the-fold LCP) covers must not wait for hydration + onLoad
  // to flip from opacity-0 to opacity-100.
  const isRevealed = priority || loadedUrl === src;

  const handleError = () => {
    if (src !== fallbackUrl) {
      setFailedPrimaryUrl(primaryUrl);
    } else {
      setLoadedUrl(src);
    }
  };

  return (
    <div className={cn("relative aspect-video w-full overflow-hidden bg-muted", containerClassName)}>
      {!isRevealed && (
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-muted via-muted/60 to-muted animate-pulse"
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        width={1200}
        height={675}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        decoding={priority ? "sync" : "async"}
        onLoad={() => setLoadedUrl(src)}
        onError={handleError}
        className={cn(
          "h-full w-full object-cover transition-[transform,opacity] duration-500",
          isRevealed ? "opacity-100" : "opacity-0",
          className,
        )}
      />
    </div>
  );
}
