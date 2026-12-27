"use client";

import { QueryErrorBoundary } from "@/components/ErrorBoundary";
import { ActiveChallenges } from "@/components/challenges/ActiveChallenges";
import { ChallengeDeck } from "@/components/challenges/ChallengeDeck";
import { ChallengeLeaderboard } from "@/components/challenges/ChallengeLeaderboard";
import type { LeaderboardUser, UserRankInfo } from "@/components/challenges/ChallengeLeaderboard";
import { Button } from "@/components/ui/button";
import { useDeckChallenges } from "@/hooks/queries/useChallenges";
import type { AuthUser } from "@/lib/data/auth";
import type { InitialProductStateType } from "@/types/product.types";
import { LazyMotion, MotionConfig, domAnimation, m } from "framer-motion";
import { ChevronRight, Sparkles, Target, TrendingUp, Users } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";

// Decorative background shader (~9.5 KB gzip with its WGSL loader): deferred
// past first load so it never delays the challenge route's initial paint
// (B-3-1). The component is aria-hidden, pointer-events-none and absolutely
// positioned, so late mount causes no layout shift; its static fallback lives
// inside the component.
const FloatingOrbs = dynamic(() => import("@/components/gpu/FloatingOrbs").then((m) => m.FloatingOrbs), { ssr: false });

// Interaction-gated reveal dialog (Tinder-style card deck, ~9 KB gzip): also
// deferred past first load (B-3-1). Kept mounted so the dialog's own
// open/close animations are unchanged; the chunk loads at hydration, long
// before any user action can open it.
const ChallengeRevealModal = dynamic(
  () => import("@/components/modals/challenge-reveal/ChallengeRevealModal").then((m) => m.ChallengeRevealModal),
  { ssr: false },
);

interface ChallengesClientProps {
  searchTerm?: string;
  challenges: InitialProductStateType[];
  user: AuthUser | null;
  stats: { totalChallenges: number; totalParticipants: number; totalXpEarned: number };
  leaderboard: LeaderboardUser[];
  currentUserRank: UserRankInfo | null;
}

// Format large numbers with K/M suffix
function formatNumber(num: number): string {
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (num >= 1_000) {
    return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return num.toString();
}

export function ChallengesClient({
  searchTerm = "",
  challenges: initialChallenges,
  user,
  stats,
  leaderboard,
  currentUserRank,
}: ChallengesClientProps) {
  const [revealModalOpen, setRevealModalOpen] = useState(false);
  const [hasOpenedModal, setHasOpenedModal] = useState(false);
  const [activeChallenge, setActiveChallenge] = useState<InitialProductStateType | null>(null);
  const isAuth = !!user;

  // Use React Query with server-side initial data for optimal hydration
  const { data: challenges } = useDeckChallenges(initialChallenges, { limit: 12, searchTerm });

  // Handle deck card click - store the active card and open modal
  const handleDeckCardClick = (challenge: InitialProductStateType) => {
    setActiveChallenge(challenge);
    setHasOpenedModal(true);
    setRevealModalOpen(true);
  };

  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation} strict>
        {/* Full-screen Hero with Deck as Centerpiece */}
        <HeroSection
          stats={stats}
          isAuth={isAuth}
          challenges={challenges}
          onCardClick={handleDeckCardClick}
          leaderboard={leaderboard}
          currentUserRank={currentUserRank}
        />

        {/* Challenge Reveal Modal — mounted lazily after first user interaction */}
        {hasOpenedModal && (
          <ChallengeRevealModal
            open={revealModalOpen}
            onOpenChange={setRevealModalOpen}
            challenges={challenges}
            activeChallenge={activeChallenge}
          />
        )}
      </LazyMotion>
    </MotionConfig>
  );
}

// ============================================================================
// Hero Section - Immersive Full-Screen Experience
// ============================================================================

function HeroSection({
  stats,
  isAuth,
  challenges,
  onCardClick,
  leaderboard,
  currentUserRank,
}: {
  stats: { totalChallenges: number; totalParticipants: number; totalXpEarned: number };
  isAuth: boolean;
  challenges: InitialProductStateType[];
  onCardClick: (challenge: InitialProductStateType) => void;
  leaderboard: LeaderboardUser[];
  currentUserRank: UserRankInfo | null;
}) {
  return (
    <div className="relative min-h-[calc(100dvh-4rem)] overflow-hidden bg-gradient-to-br from-background via-primary/5 to-teal-500/5">
      {/* GPU-accelerated background orbs */}
      <FloatingOrbs opacity={0.5} />

      {/* Content */}
      <div className="relative min-h-[calc(100dvh-4rem)] px-4 sm:px-6 lg:px-8 py-12">
        {/* Main content wrapper with sidebar layout on large screens */}
        <div className="mx-auto flex max-w-[1440px] flex-col gap-8 xl:flex-row xl:items-start xl:justify-center xl:gap-12">
          {/* Main content area */}
          <div className="flex flex-col items-center justify-center flex-1">
            {/* Top badge */}
            <m.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 }}
              className="mb-8"
            >
              <div className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-primary/10 backdrop-blur-sm border border-primary/20 text-primary">
                <Sparkles className="w-4 h-4" />
                <span className="text-sm font-medium">Discover Your Next Challenge</span>
              </div>
            </m.div>

            {/* Main headline */}
            <m.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3 }}
              className="text-center mb-8"
            >
              <h1 className="font-display text-4xl sm:text-5xl lg:text-6xl xl:text-5xl font-bold text-foreground mb-4 [text-wrap:balance]">
                Make the World{" "}
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-primary via-pink-500 to-teal-500 dark:to-teal-300">
                  Better
                </span>
              </h1>
              <p className="text-lg sm:text-xl text-muted-foreground max-w-2xl mx-auto">
                Shuffle through challenges, accept your mission, and earn XP while making a positive impact.
              </p>
            </m.div>

            {/* The Star: Challenge Deck */}
            <m.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: 0.5, type: "spring", stiffness: 200, damping: 20 }}
              className="relative mb-12"
            >
              {/* Glow ring behind deck */}
              <div className="absolute -inset-8 bg-gradient-to-r from-primary/20 via-teal-500/20 to-orange-500/20 rounded-[3rem] blur-2xl opacity-60" />

              <ChallengeDeck challenges={challenges} onCardClick={onCardClick} autoShuffle className="relative z-10" />
            </m.div>

            {/* Stats row */}
            <m.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.7 }}
              className="flex flex-wrap justify-center gap-4 mb-8"
            >
              <StatCard icon={Target} value={stats.totalChallenges} label="Challenges" />
              <StatCard icon={Users} value={stats.totalParticipants} label="Participants" />
              <StatCard icon={TrendingUp} value={formatNumber(stats.totalXpEarned)} label="XP Earned" />
            </m.div>

            {/* CTA for non-auth users */}
            {!isAuth && (
              <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.9 }}>
                <Button
                  asChild
                  size="lg"
                  className="gap-2 bg-gradient-to-r from-primary to-teal-500 hover:from-primary/90 hover:to-teal-500/90 shadow-lg shadow-primary/25"
                >
                  <Link href="/auth/login">
                    Join the Movement
                    <ChevronRight className="w-4 h-4" />
                  </Link>
                </Button>
              </m.div>
            )}
          </div>

          {/* Sidebar: Active Challenges + Leaderboard */}
          <m.aside
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.6, type: "spring", stiffness: 200, damping: 25 }}
            className="w-full xl:w-80 xl:shrink-0 xl:sticky xl:top-24 space-y-4"
          >
            {/* Active Challenges (only shown when authenticated) */}
            {isAuth && (
              <QueryErrorBoundary featureName="Active Challenges">
                <ActiveChallenges />
              </QueryErrorBoundary>
            )}

            {/* Leaderboard */}
            <ChallengeLeaderboard initialData={leaderboard} currentUserRank={currentUserRank} />
          </m.aside>
        </div>
      </div>
    </div>
  );
}

function StatCard({ icon: Icon, value, label }: { icon: React.ElementType; value: number | string; label: string }) {
  return (
    <m.div
      whileHover={{ scale: 1.05 }}
      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-card/50 backdrop-blur-sm border border-border/50"
    >
      <div className="p-1.5 rounded-lg bg-primary/10">
        <Icon className="w-4 h-4 text-primary" />
      </div>
      <div className="text-start">
        <div className="text-lg font-bold text-foreground">{value}</div>
        <div className="text-xs text-muted-foreground">{label}</div>
      </div>
    </m.div>
  );
}

export default ChallengesClient;
