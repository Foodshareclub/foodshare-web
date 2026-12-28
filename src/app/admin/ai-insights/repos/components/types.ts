export interface RepoConfig {
  id: string;
  full_name: string;
  enabled: boolean;
  auto_review: boolean;
  categories: string[];
  ignore_paths: string[];
  custom_instructions: string | null;
}

export interface RepoFormData {
  full_name: string;
  enabled: boolean;
  auto_review: boolean;
  categories: string[];
  ignore_paths: string[];
  custom_instructions: string;
}
