export type ReviewResult = { line_comments?: Array<{ severity?: string }> } | null;

export interface Review {
  id: string;
  repo_full_name: string;
  pr_number: number;
  status: string;
  result: ReviewResult;
  created_at: string;
  is_incremental: boolean;
}

export interface RepoConfig {
  id: string;
  full_name: string;
  enabled: boolean;
  auto_review: boolean;
}

export interface PR {
  number: number;
  title: string;
  state: string;
  url: string;
}
