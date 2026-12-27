"use client";

/**
 * ProfileActions - Thin client wrapper for profile action buttons
 * Handles navigation that requires useRouter
 */

import { Mail } from "lucide-react";
import { useRouter } from "next/navigation";

interface ProfileActionsProps {
  profileId: string;
  isAuthenticated: boolean;
}

export function ProfileActions({ profileId, isAuthenticated }: ProfileActionsProps) {
  const router = useRouter();

  return (
    <div className="flex flex-col sm:flex-row items-center gap-3">
      {/* Contact Button (Only for authenticated users) */}
      {isAuthenticated && (
        <button
          type="button"
          onClick={() => router.push(`/chat?user=${profileId}`)}
          className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-brand px-7 text-sm font-semibold text-white shadow-sm transition-all hover:bg-brand-hover hover:shadow-md active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:w-auto"
        >
          <Mail className="size-4" aria-hidden="true" />
          <span>Send Message</span>
        </button>
      )}

      {/* Back Button */}
      <button
        type="button"
        onClick={() => router.back()}
        className="flex h-12 w-full cursor-pointer items-center justify-center rounded-xl border border-border/80 px-6 text-sm font-semibold text-foreground transition-all hover:bg-muted/60 active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:w-auto"
      >
        <span>← Back</span>
      </button>
    </div>
  );
}
