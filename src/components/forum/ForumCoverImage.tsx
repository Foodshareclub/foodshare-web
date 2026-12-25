"use client";

import { cn } from "@/lib/utils";
import Image from "next/image";
import { useEffect, useState } from "react";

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
 * Uses Next.js image optimization to serve right-sized AVIF/WebP covers,
 * keeps priority LCP images immediately visible (never gated on client onLoad),
 * and seamlessly falls back to a local context-matched cover if the remote image fails.
 */
export function ForumCoverImage({
  primaryUrl,
  fallbackUrl,
  alt,
  priority = false,
  className,
  containerClassName,
}: ForumCoverImageProps) {
  const [src, setSrc] = useState(primaryUrl);
  const [loaded, setLoaded] = useState(priority);

  useEffect(() => {
    setSrc(primaryUrl);
    setLoaded(priority);
  }, [primaryUrl, priority]);

  const handleError = () => {
    if (src !== fallbackUrl) {
      setSrc(fallbackUrl);
      setLoaded(priority);
    } else {
      setLoaded(true);
    }
  };

  return (
    <div className={cn("relative aspect-video w-full overflow-hidden bg-muted", containerClassName)}>
      {!priority && !loaded && (
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-muted via-muted/60 to-muted animate-pulse motion-reduce:animate-none"
        />
      )}
      <Image
        src={src}
        alt={alt}
        fill
        sizes="(min-width: 1280px) 420px, (min-width: 768px) 50vw, 100vw"
        priority={priority}
        fetchPriority={priority ? "high" : undefined}
        loading={priority ? "eager" : "lazy"}
        onLoad={() => setLoaded(true)}
        onError={handleError}
        className={cn(
          "object-cover transition-all duration-500 motion-reduce:transition-none",
          priority || loaded ? "opacity-100" : "opacity-0",
          className,
        )}
      />
    </div>
  );
}
