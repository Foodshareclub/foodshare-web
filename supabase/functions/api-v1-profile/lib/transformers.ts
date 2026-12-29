import { formatDisplayName } from "../../_shared/transformers.ts";

export function transformProfile(data: Record<string, unknown>) {
  return {
    id: data.id,
    name: formatDisplayName(data),
    firstName: data.first_name,
    lastName: data.second_name,
    bio: data.bio,
    phone: data.phone,
    location: data.location,
    avatarUrl: data.avatar_url,
    isVolunteer: typeof data.is_volunteer === "boolean" ? data.is_volunteer : null,
    // No source columns exist for these rating fields on profiles.
    ratingCount: null,
    ratingAverage: null,
    // `created_time`, not `created_at` — that is the column profiles has.
    createdAt: data.created_time ?? data.created_at,
    updatedAt: data.updated_at,
    profileVisibility: data.profile_visibility || "public",
  };
}
