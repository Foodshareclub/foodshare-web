/**
 * Admin Users Data Layer
 * Server-side data fetching for admin user management
 */

import { escapeFilterValue } from "@/lib/strings";
import { createAdminClient } from "@/lib/supabase/admin";
import {} from "@/lib/supabase/server";
import { requireAdmin } from "./admin-check";

// ============================================================================
// Types
// ============================================================================

export interface AdminUserProfile {
  id: string;
  first_name: string | null;
  second_name: string | null;
  email: string | null;
  avatar_url: string | null;
  is_active: boolean;
  is_verified: boolean;
  created_time: string;
  last_seen_at: string | null;
  roles?: string[];
}

export interface AdminUsersFilter {
  search?: string;
  role?: string;
  isActive?: boolean;
  page?: number;
  limit?: number;
  sortBy?: "created_time" | "last_seen_at" | "first_name" | "email";
  sortOrder?: "asc" | "desc";
}

export interface AdminUsersResult {
  users: AdminUserProfile[];
  total: number;
  page: number;
  totalPages: number;
}

export interface UserStats {
  total: number;
  active: number;
  verified: number;
  admins: number;
  newThisWeek: number;
}

// ============================================================================
// Data Functions
// ============================================================================

/**
 * Get admin users with filters and pagination
 * NOTE: Uses createClient() (cookies-dependent) - NOT cached
 */
export async function getAdminUsers(filters: AdminUsersFilter = {}): Promise<AdminUsersResult> {
  await requireAdmin();
  const supabase = createAdminClient();

  const { search, role, isActive, page = 1, limit = 20, sortBy = "created_time", sortOrder = "desc" } = filters;

  const offset = (page - 1) * limit;

  // Build base query with user_roles join
  let query = supabase.from("profiles").select(
    `
      id,
      first_name,
      second_name,
      email,
      avatar_url,
      is_active,
      is_verified,
      created_time,
      last_seen_at,
      user_roles(roles(name))
    `,
    { count: "exact" },
  );

  // Apply search filter.
  // Escaped, because `.or()` takes a raw PostgREST filter expression: an
  // unescaped value containing a comma or a parenthesis changes the
  // expression rather than searching for it. `getAdminListings` already
  // escapes its equivalent; this one did not.
  if (search?.trim()) {
    const safe = escapeFilterValue(search.trim());
    query = query.or(`first_name.ilike.%${safe}%,second_name.ilike.%${safe}%,email.ilike.%${safe}%`);
  }

  // Apply active filter
  if (isActive !== undefined) {
    query = query.eq("is_active", isActive);
  }

  // Role filter, in the query rather than after it.
  //
  // Filtering the page in JS meant the role predicate never affected which
  // rows were fetched: an admin filtering `?role=admin` got whichever 20
  // users that page happened to contain, filtered down to zero, while
  // `total` still counted the unfiltered table. The list was empty and the
  // pager still claimed twelve pages of admins. `user_roles!inner` makes the
  // role both a filter and a join condition, so the count and the rows agree.
  if (role && role !== "all") {
    query = query.eq("user_roles.roles.name", role);
  }

  // Apply sorting
  query = query.order(sortBy, { ascending: sortOrder === "asc" });

  // Apply pagination
  query = query.range(offset, offset + limit - 1);

  const { data, count, error } = await query;

  if (error) throw new Error(error.message);

  // Transform data to extract roles from user_roles join
  const users: AdminUserProfile[] = (data ?? []).map((user) => {
    // Supabase returns user_roles as array with nested roles object
    const userRoles = (user.user_roles as unknown as Array<{ roles: { name: string } | null }>) ?? [];
    const roles = userRoles.map((ur) => ur.roles?.name).filter((name): name is string => !!name);

    return {
      id: user.id,
      first_name: user.first_name,
      second_name: user.second_name,
      email: user.email,
      avatar_url: user.avatar_url,
      is_active: user.is_active,
      is_verified: user.is_verified,
      created_time: user.created_time,
      last_seen_at: user.last_seen_at,
      roles,
    };
  });

  return {
    users,
    total: count ?? 0,
    page,
    totalPages: Math.ceil((count ?? 0) / limit),
  };
}

/**
 * Get cached admin users
 * NOTE: getAdminUsers uses createClient() (cookies-dependent), so this
 */
export const getCachedAdminUsers = getAdminUsers;

/**
 * Get single user by ID for admin
 * NOTE: Uses createClient() (cookies-dependent) - NOT cached
 */
export async function getAdminUserById(id: string): Promise<AdminUserProfile | null> {
  await requireAdmin();
  const supabase = createAdminClient();

  const { data, error } = await supabase
    .from("profiles")
    .select(
      `
      id,
      first_name,
      second_name,
      email,
      avatar_url,
      is_active,
      is_verified,
      created_time,
      last_seen_at
    `,
    )
    .eq("id", id)
    .single();

  if (error) return null;

  return data as AdminUserProfile;
}

/**
 * Get user statistics for admin dashboard
 * Uses createCachedClient() - SAFE to cache
 */
export async function getUserStats(): Promise<UserStats> {
  await requireAdmin();

  const supabase = createAdminClient();

  const oneWeekAgo = new Date();
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

  const [{ count: total }, { count: active }, { count: verified }, { count: admins }, { count: newThisWeek }] =
    await Promise.all([
      supabase.from("profiles").select("*", { count: "exact", head: true }),
      supabase.from("profiles").select("*", { count: "exact", head: true }).eq("is_active", true),
      supabase.from("profiles").select("*", { count: "exact", head: true }).eq("is_verified", true),
      // Count admins from user_roles table by joining with roles
      supabase
        .from("user_roles")
        .select("*, roles!inner(name)", { count: "exact", head: true })
        .eq("roles.name", "admin"),
      supabase
        .from("profiles")
        .select("*", { count: "exact", head: true })
        .gte("created_time", oneWeekAgo.toISOString()),
    ]);

  return {
    total: total ?? 0,
    active: active ?? 0,
    verified: verified ?? 0,
    admins: admins ?? 0,
    newThisWeek: newThisWeek ?? 0,
  };
}

/**
 * Assign a role to a user (upsert on profile_id + role_id).
 *
 * The write goes through the admin client on purpose: `user_roles` has no
 * INSERT/UPSERT policy for user sessions — `user_roles_admin_manage` is
 * `WITH CHECK (false)`, and the select-own policy's comment is explicit that
 * "Admin operations require service role client." A user-session client
 * cannot write another user's role assignment; RLS rejects the upsert.
 *
 * Precondition: the caller has already verified admin access (the admin
 * server actions guard with `checkUserIsAdmin()` before calling this).
 */
export async function assignUserRole(profileId: string, roleId: string): Promise<{ error: string | null }> {
  const supabase = createAdminClient();

  const { error } = await supabase
    .from("user_roles")
    .upsert({ profile_id: profileId, role_id: roleId }, { onConflict: "profile_id,role_id" });

  return { error: error?.message ?? null };
}
