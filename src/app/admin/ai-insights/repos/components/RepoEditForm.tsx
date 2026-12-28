"use client";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectValue } from "@/components/ui/select";

import type { RepoFormData } from "./types";

interface RepoEditFormProps {
  formData: RepoFormData;
  loading: boolean;
  onFullNameChange: (value: string) => void;
  onAutoReviewChange: (enabled: boolean) => void;
  onCategoriesChange: (categories: string[]) => void;
  onIgnorePathsChange: (paths: string[]) => void;
  onCustomInstructionsChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

export function RepoEditForm({
  formData,
  loading,
  onFullNameChange,
  onAutoReviewChange,
  onCategoriesChange,
  onIgnorePathsChange,
  onCustomInstructionsChange,
  onSubmit,
  onCancel,
}: RepoEditFormProps) {
  return (
    <Card className="bg-zinc-900 border-zinc-800">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-white text-base md:text-lg">Connect Repository</CardTitle>
        <Button onClick={onCancel} className="bg-zinc-700 hover:bg-zinc-600 text-sm px-2 py-1">
          Cancel
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="repo-full-name" className="text-sm text-zinc-400 block mb-1">
                Repository (owner/repo)
              </label>
              <Input
                id="repo-full-name"
                value={formData.full_name}
                onChange={(e) => onFullNameChange(e.target.value)}
                placeholder="foodshare/foodshare-web"
                disabled={loading}
                className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </div>
            <div>
              <span className="text-sm text-zinc-400 block mb-1">Auto-Review PRs</span>
              <Select onValueChange={(v) => onAutoReviewChange(v === "true")} disabled={loading}>
                <SelectValue>Enabled</SelectValue>
                <SelectValue>Disabled</SelectValue>
              </Select>
            </div>
          </div>

          <div>
            <span className="text-sm text-zinc-400 block mb-1">Focus Areas</span>
            <Select onValueChange={(v) => onCategoriesChange(v.split(", ").filter(Boolean))} disabled={loading}>
              <SelectValue>Security</SelectValue>
              <SelectValue>Bugs</SelectValue>
              <SelectValue>Performance</SelectValue>
              <SelectValue>Documentation</SelectValue>
            </Select>
          </div>

          <div>
            <label htmlFor="repo-ignore-paths" className="text-sm text-zinc-400 block mb-1">
              Ignore Paths (comma-separated)
            </label>
            <Input
              id="repo-ignore-paths"
              value={
                formData.ignore_paths
                  .join(", ")
                  ?.split(", ")
                  .filter((s: string) => s.length > 0)
                  .join(", ") || ""
              }
              onChange={(e) => onIgnorePathsChange(e.target.value.split(",").filter((s: string) => s.length > 0))}
              placeholder="e.g. docs/, tests/"
              disabled={loading}
              className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div>
            <label htmlFor="repo-custom-instructions" className="text-sm text-zinc-400 block mb-1">
              Custom Instructions
            </label>
            <Input
              id="repo-custom-instructions"
              value={formData.custom_instructions || ""}
              onChange={(e) => onCustomInstructionsChange(e.target.value)}
              placeholder="e.g. Focus on security vulnerabilities and performance bottlenecks"
              disabled={loading}
              className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div className="flex gap-3">
            <Button type="submit" disabled={loading}>
              {loading ? "Saving..." : "Save Configuration"}
            </Button>
            <Button
              type="button"
              onClick={onCancel}
              disabled={loading}
              className="bg-zinc-700 hover:bg-zinc-600 text-sm px-3 py-1"
            >
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
