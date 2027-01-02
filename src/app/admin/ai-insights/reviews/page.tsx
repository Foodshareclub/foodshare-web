"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { QuickReviewCard } from "./components/QuickReviewCard";
import { RecentReviewsList } from "./components/RecentReviewsList";
import { ReviewStats } from "./components/ReviewStats";
import type { PR, RepoConfig, Review } from "./components/types";

export default function ReviewsPage() {
  const router = useRouter();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [repos, setRepos] = useState<RepoConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRepo, setSelectedRepo] = useState("");
  const [prs, _setPrs] = useState<PR[]>([]);
  const [selectedPr, setSelectedPr] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [reviewProgress, setReviewProgress] = useState("");
  const [postToGithub, setPostToGithub] = useState(true);

  const loadReviews = useCallback(() => {
    fetch("/api/admin/reviews")
      .then((r) => r.json())
      .then((data) => {
        setReviews(data.reviews || []);
        setRepos(data.repos || []);
      })
      .catch(() => {
        setReviews([]);
        setRepos([]);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const refreshRepos = useCallback(() => {
    fetch("/api/admin/repos/config")
      .then((r) => r.json())
      .then((data) => {
        setRepos(data.configs || []);
      })
      .catch(() => {
        setRepos([]);
      });
  }, []);

  useEffect(() => {
    loadReviews();
    refreshRepos();
  }, [loadReviews, refreshRepos]);

  const runReview = async () => {
    if (!selectedRepo || !selectedPr) return;
    setReviewing(true);
    setReviewProgress("Fetching PR diff...");
    const [owner, repo] = selectedRepo.split("/");
    try {
      setReviewProgress("Analyzing code with AI...");
      const res = await fetch("/api/admin/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner,
          repo,
          pr_number: Number.parseInt(selectedPr),
          post: postToGithub,
        }),
      });
      if (res.ok) {
        setReviewProgress("Review complete!");
        loadReviews();
        setSelectedPr("");
      } else {
        const err = await res.json();
        setReviewProgress(`Error: ${err.error}`);
      }
    } catch {
      setReviewProgress("Review failed");
    } finally {
      setTimeout(() => {
        setReviewing(false);
        setReviewProgress("");
      }, 2000);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin motion-reduce:animate-none" />
        <p className="text-zinc-500">Loading reviews...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-bold text-white">AI Code Reviews</h1>
          <p className="text-zinc-500 text-sm md:text-base">AI-powered code review for pull requests</p>
        </div>
        <div className="text-xs text-zinc-600 hidden md:block">
          <kbd className="px-2 py-1 bg-zinc-800 rounded">⌘+Enter</kbd> Run review •
          <kbd className="px-2 py-1 bg-zinc-800 rounded ms-2">⌘+R</kbd> View reviews
        </div>
      </div>

      <QuickReviewCard
        repos={repos}
        prs={prs}
        loading={loading}
        selectedRepo={selectedRepo}
        selectedPr={selectedPr}
        postToGithub={postToGithub}
        reviewing={reviewing}
        reviewProgress={reviewProgress}
        onRepoSelect={(value) => {
          setSelectedRepo(value);
          setSelectedPr("");
        }}
        onPrSelect={setSelectedPr}
        onPostToGithubToggle={setPostToGithub}
        onRunReview={runReview}
      />

      <ReviewStats reviews={reviews} repos={repos} />

      <RecentReviewsList reviews={reviews} />
    </div>
  );
}
