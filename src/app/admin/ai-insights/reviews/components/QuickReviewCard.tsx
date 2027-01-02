"use client";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import type { PR, RepoConfig } from "./types";

interface QuickReviewCardProps {
  repos: RepoConfig[];
  prs: PR[];
  loading: boolean;
  selectedRepo: string;
  selectedPr: string;
  postToGithub: boolean;
  reviewing: boolean;
  reviewProgress: string;
  onRepoSelect: (value: string) => void;
  onPrSelect: (value: string) => void;
  onPostToGithubToggle: (checked: boolean) => void;
  onRunReview: () => void;
}

export function QuickReviewCard({
  repos,
  prs,
  loading,
  selectedRepo,
  selectedPr,
  postToGithub,
  reviewing,
  reviewProgress,
  onRepoSelect,
  onPrSelect,
  onPostToGithubToggle,
  onRunReview,
}: QuickReviewCardProps) {
  return (
    <Card className="bg-gradient-to-r from-emerald-900/20 to-zinc-900 border-emerald-800/50">
      <CardHeader className="pb-2 md:pb-4">
        <CardTitle className="text-white flex items-center gap-2 text-lg">
          <span>⚡</span> Quick Review
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
          <div>
            <label htmlFor="review-filter-repo" className="text-sm text-zinc-400 block mb-1">
              Repository
            </label>
            <select
              value={selectedRepo}
              onChange={(e) => onRepoSelect(e.target.value)}
              className="w-full px-3 md:px-4 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-white text-sm"
            >
              <option value="">Select repository...</option>
              {repos
                .filter((r) => r.enabled)
                .map((repo) => (
                  <option key={repo.id} value={repo.full_name}>
                    {repo.full_name}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label htmlFor="review-filter-pr" className="text-sm text-zinc-400 block mb-1">
              Pull Request
            </label>
            <div className="flex gap-2">
              <select
                value={selectedPr}
                onChange={(e) => onPrSelect(e.target.value)}
                disabled={!selectedRepo || loading}
                className="flex-1 px-3 md:px-4 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-white text-sm disabled:opacity-50"
              >
                <option value="">
                  {loading ? "Loading PRs..." : prs.length === 0 && selectedRepo ? "No PRs found" : "Select PR..."}
                </option>
                {prs.map((pr) => (
                  <option key={pr.number} value={pr.number}>
                    #{pr.number} {pr.state === "closed" ? "✓" : "○"} {pr.title.slice(0, 35)}
                    {pr.title.length > 35 ? "..." : ""}
                  </option>
                ))}
              </select>
              {selectedPr && prs.find((p) => p.number === Number.parseInt(selectedPr))?.url && (
                <a
                  href={prs.find((p) => p.number === Number.parseInt(selectedPr))?.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-zinc-400 hover:text-white hover:border-zinc-600 transition-colors"
                  title="View on GitHub"
                >
                  ↗
                </a>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-zinc-400 cursor-pointer">
            <input
              type="checkbox"
              checked={postToGithub}
              onChange={(e) => onPostToGithubToggle(e.target.checked)}
              className="rounded bg-zinc-800 border-zinc-700 text-emerald-500"
            />
            Post review to GitHub
          </label>
          <Button
            onClick={onRunReview}
            disabled={reviewing || !selectedRepo || !selectedPr}
            className="bg-emerald-600 hover:bg-emerald-700 px-6 md:px-8 w-full md:w-auto"
          >
            {reviewing ? (
              <span className="flex items-center gap-2">
                <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin motion-reduce:animate-none" />
                {reviewProgress || "Reviewing..."}
              </span>
            ) : (
              "🔍 Start Review"
            )}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
