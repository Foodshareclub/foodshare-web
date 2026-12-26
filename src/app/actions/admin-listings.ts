"use server";

/**
 * Admin Listings Server Actions
 * Mutations for admin CRM listings management
 *
 * Supports dual-mode routing:
 * - Edge Function path (when USE_EDGE_FUNCTIONS_FOR_ADMIN=true)
 * - Direct Supabase path (fallback)
 */

import {
  activateListingAPI,
  bulkActivateListingsAPI,
  bulkDeactivateListingsAPI,
  bulkDeleteListingsAPI,
  deactivateListingAPI,
  deleteListingAPI as deleteListingEdge,
  toUpdateListingRequest,
  updateAdminNotesAPI,
  updateListingAPI,
  updateUserRolesAPI,
} from "@/lib/api";
import { logAdminAction, requireAdmin } from "@/lib/data/admin-check";
import { invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import {
  STATEMENT_HIDDEN,
  STATEMENT_REMOVED,
  statementOr,
} from "@/lib/moderation-statements";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

// Feature flag for Edge Function migration
const USE_EDGE_FUNCTIONS = process.env.USE_EDGE_FUNCTIONS_FOR_ADMIN === "true";

// ============================================================================
// Types
// ============================================================================

export interface UpdateListingData {
  post_name?: string;
  post_description?: string;
  post_type?: string;
  pickup_time?: string;
  available_hours?: string;
  post_address?: string;
  /** Volunteer skills, comma-separated (posts.condition, varchar(20)). */
  condition?: string;
  is_active?: boolean;
  admin_notes?: string;
}

interface ActionResult {
  success: boolean;
  error?: string;
}

type AdminGuard = { ok: true; adminId: string } | { ok: false; error: string };

/**
 * Resolve the caller's admin identity, or the reason they don't have one.
 *
 * This MUST run before anything else in every action below. Previously the
 * `USE_EDGE_FUNCTIONS` branch returned before `requireAdmin()` was ever reached,
 * so with `USE_EDGE_FUNCTIONS_FOR_ADMIN=true` none of these actions authorized
 * anyone — including `updateUserRoles`, which grants `admin`/`superadmin`, and
 * including the self-demotion guard that lives below it. Authorization must not
 * depend on a remote function re-implementing it.
 */
async function guardAdmin(): Promise<AdminGuard> {
  try {
    return { ok: true, adminId: await requireAdmin() };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Admin access required",
    };
  }
}

// ============================================================================
// Server Actions
// ============================================================================

/**
 * Update a listing (admin can edit any listing)
 */
export async function updateListing(
  id: number,
  data: UpdateListingData,
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  // ==========================================================================
  // Edge Function Path (when enabled)
  // ==========================================================================
  if (USE_EDGE_FUNCTIONS) {
    const result = await updateListingAPI(id, toUpdateListingRequest(data));

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      invalidateTag(CACHE_TAGS.PRODUCTS);
      invalidateTag(CACHE_TAGS.PRODUCT(id));
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to update listing",
    };
  }

  // ==========================================================================
  // Direct Supabase Path (fallback)
  // ==========================================================================
  try {
    const { adminId } = auth;
    const supabase = await createClient();

    const { error } = await supabase
      .from("posts")
      .update({
        ...data,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);

    if (error) return { success: false, error: error.message };

    await logAdminAction("update_listing", "post", String(id), adminId, {
      updated_fields: Object.keys(data),
    });

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
    invalidateTag(CACHE_TAGS.PRODUCTS);
    invalidateTag(CACHE_TAGS.PRODUCT(id));

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Activate a listing (approve)
 */
export async function activateListing(id: number): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  if (USE_EDGE_FUNCTIONS) {
    const result = await activateListingAPI(id);

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      invalidateTag(CACHE_TAGS.PRODUCTS);
      invalidateTag(CACHE_TAGS.PRODUCT(id));
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to activate listing",
    };
  }

  try {
    const { adminId } = auth;
    const supabase = await createClient();

    const { error } = await supabase
      .from("posts")
      .update({ is_active: true, updated_at: new Date().toISOString() })
      .eq("id", id);

    if (error) return { success: false, error: error.message };

    await logAdminAction("activate_listing", "post", String(id), adminId);

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
    invalidateTag(CACHE_TAGS.PRODUCTS);
    invalidateTag(CACHE_TAGS.PRODUCT(id));

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Deactivate a listing
 */
export async function deactivateListing(
  id: number,
  reason?: string,
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  if (USE_EDGE_FUNCTIONS) {
    const result = await deactivateListingAPI(id, reason);

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      invalidateTag(CACHE_TAGS.PRODUCTS);
      invalidateTag(CACHE_TAGS.PRODUCT(id));
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to deactivate listing",
    };
  }

  try {
    const { adminId } = auth;
    const supabase = await createClient();

    const { error } = await supabase
      .from("posts")
      .update({
        is_active: false,
        admin_notes: reason || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);

    if (error) return { success: false, error: error.message };

    // DSA: record the statement of reasons (best-effort — the enforcement
    // already committed; the warn is the alertable signal).
    const { error: statementError } = await supabase
      .from("moderation_actions")
      .insert({
        action_type: "listing_hidden",
        source: "admin_listing_action",
        post_id: id,
        actor_id: adminId,
        statement_of_reasons: statementOr(reason, STATEMENT_HIDDEN),
      });
    if (statementError) {
      console.warn(
        `[moderation_actions] Failed to record hidden statement for post ${id}:`,
        statementError,
      );
    }

    await logAdminAction("deactivate_listing", "post", String(id), adminId, {
      reason,
    });

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
    invalidateTag(CACHE_TAGS.PRODUCTS);
    invalidateTag(CACHE_TAGS.PRODUCT(id));

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Delete a listing permanently
 */
export async function deleteListing(
  id: number,
  reason?: string,
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  if (USE_EDGE_FUNCTIONS) {
    const result = await deleteListingEdge(id);

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      invalidateTag(CACHE_TAGS.PRODUCTS);
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to delete listing",
    };
  }

  try {
    const { adminId } = auth;
    const supabase = await createClient();

    // DSA: record BEFORE the delete — post_id FK is ON DELETE SET NULL, so the
    // row must exist while the post does. Best-effort like the edge handler.
    const { error: statementError } = await supabase
      .from("moderation_actions")
      .insert({
        action_type: "listing_removed",
        source: "admin_listing_action",
        post_id: id,
        actor_id: adminId,
        statement_of_reasons: statementOr(reason, STATEMENT_REMOVED),
      });
    if (statementError) {
      console.warn(
        `[moderation_actions] Failed to record removal statement for post ${id}:`,
        statementError,
      );
    }

    const { error } = await supabase.from("posts").delete().eq("id", id);

    if (error) return { success: false, error: error.message };

    await logAdminAction("delete_listing", "post", String(id), adminId);

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
    invalidateTag(CACHE_TAGS.PRODUCTS);

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Bulk activate listings
 */
export async function bulkActivateListings(
  ids: number[],
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  if (USE_EDGE_FUNCTIONS) {
    const result = await bulkActivateListingsAPI(ids);

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      invalidateTag(CACHE_TAGS.PRODUCTS);
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to bulk activate",
    };
  }

  try {
    const { adminId } = auth;
    const supabase = await createClient();

    const { error } = await supabase
      .from("posts")
      .update({ is_active: true, updated_at: new Date().toISOString() })
      .in("id", ids);

    if (error) return { success: false, error: error.message };

    await logAdminAction(
      "bulk_activate_listings",
      "post",
      ids.join(","),
      adminId,
      {
        count: ids.length,
      },
    );

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
    invalidateTag(CACHE_TAGS.PRODUCTS);

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Bulk deactivate listings
 */
export async function bulkDeactivateListings(
  ids: number[],
  reason?: string,
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  if (USE_EDGE_FUNCTIONS) {
    const result = await bulkDeactivateListingsAPI(ids, reason);

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      invalidateTag(CACHE_TAGS.PRODUCTS);
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to bulk deactivate",
    };
  }

  try {
    const { adminId } = auth;
    const supabase = await createClient();

    const { error } = await supabase
      .from("posts")
      .update({
        is_active: false,
        admin_notes: reason || null,
        updated_at: new Date().toISOString(),
      })
      .in("id", ids);

    if (error) return { success: false, error: error.message };

    // DSA: one statement row per id (best-effort; enforcement already committed).
    const { error: statementError } = await supabase
      .from("moderation_actions")
      .insert(
        ids.map((listingId) => ({
          action_type: "listing_hidden",
          source: "admin_listing_action",
          post_id: listingId,
          actor_id: adminId,
          statement_of_reasons: statementOr(reason, STATEMENT_HIDDEN),
        })),
      );
    if (statementError) {
      console.warn(
        `[moderation_actions] Failed to record hidden statements for ${ids.length} posts:`,
        statementError,
      );
    }

    await logAdminAction(
      "bulk_deactivate_listings",
      "post",
      ids.join(","),
      adminId,
      {
        count: ids.length,
        reason,
      },
    );

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
    invalidateTag(CACHE_TAGS.PRODUCTS);

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Bulk delete listings
 */
export async function bulkDeleteListings(
  ids: number[],
  reason?: string,
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  if (USE_EDGE_FUNCTIONS) {
    const result = await bulkDeleteListingsAPI(ids);

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      invalidateTag(CACHE_TAGS.PRODUCTS);
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to bulk delete",
    };
  }

  try {
    const { adminId } = auth;
    const supabase = await createClient();

    // DSA: record BEFORE the bulk delete — one row per id, post_id FK is ON
    // DELETE SET NULL so the rows must exist while the posts do.
    const { error: statementError } = await supabase
      .from("moderation_actions")
      .insert(
        ids.map((listingId) => ({
          action_type: "listing_removed",
          source: "admin_listing_action",
          post_id: listingId,
          actor_id: adminId,
          statement_of_reasons: statementOr(reason, STATEMENT_REMOVED),
        })),
      );
    if (statementError) {
      console.warn(
        `[moderation_actions] Failed to record removal statements for ${ids.length} posts:`,
        statementError,
      );
    }

    const { error } = await supabase.from("posts").delete().in("id", ids);

    if (error) return { success: false, error: error.message };

    await logAdminAction(
      "bulk_delete_listings",
      "post",
      ids.join(","),
      adminId,
      {
        count: ids.length,
      },
    );

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
    invalidateTag(CACHE_TAGS.PRODUCTS);

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Update admin notes for a listing
 */
export async function updateAdminNotes(
  id: number,
  notes: string,
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };

  if (USE_EDGE_FUNCTIONS) {
    const result = await updateAdminNotesAPI(id, notes);

    if (result.success) {
      invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to update notes",
    };
  }

  try {
    const { adminId } = auth;
    const supabase = await createClient();

    const { error } = await supabase
      .from("posts")
      .update({ admin_notes: notes, updated_at: new Date().toISOString() })
      .eq("id", id);

    if (error) return { success: false, error: error.message };

    await logAdminAction("update_admin_notes", "post", String(id), adminId);

    invalidateTag(CACHE_TAGS.ADMIN_LISTINGS);

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/**
 * Update user roles via user_roles junction table
 */
export async function updateUserRoles(
  userId: string,
  roles: Record<string, boolean>,
): Promise<ActionResult> {
  const auth = await guardAdmin();
  if (!auth.ok) return { success: false, error: auth.error };
  const { adminId } = auth;

  // Prevent self-demotion. Checked on both paths — an admin who can strip their
  // own admin role locks every other admin out of role management.
  if (userId === adminId && roles.admin === false) {
    return { success: false, error: "Cannot remove your own admin role" };
  }

  if (USE_EDGE_FUNCTIONS) {
    const result = await updateUserRolesAPI(userId, roles);

    if (result.success) {
      invalidateTag(CACHE_TAGS.PROFILES);
      invalidateTag(CACHE_TAGS.ADMIN);
      return { success: true };
    }

    return {
      success: false,
      error: result.error?.message || "Failed to update roles",
    };
  }

  try {
    const supabase = createAdminClient();

    // Get all role IDs from roles table
    const { data: allRoles, error: rolesError } = await supabase
      .from("roles")
      .select("id,name");

    if (rolesError) return { success: false, error: rolesError.message };

    const roleMap = new Map(allRoles?.map((r) => [r.name, r.id]) ?? []);

    // Delete existing user roles
    const { error: deleteError } = await supabase
      .from("user_roles")
      .delete()
      .eq("profile_id", userId);

    if (deleteError) return { success: false, error: deleteError.message };

    // Insert new roles
    const rolesToInsert = Object.entries(roles)
      .filter(([, enabled]) => enabled)
      .map(([roleName]) => roleMap.get(roleName))
      .filter((roleId): roleId is number => roleId !== undefined)
      .map((roleId) => ({ profile_id: userId, role_id: roleId }));

    if (rolesToInsert.length > 0) {
      const { error: insertError } = await supabase
        .from("user_roles")
        .insert(rolesToInsert);

      if (insertError) return { success: false, error: insertError.message };
    }

    await logAdminAction("update_user_roles", "profile", userId, adminId, {
      roles,
    });

    invalidateTag(CACHE_TAGS.PROFILES);
    invalidateTag(CACHE_TAGS.ADMIN);

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}
