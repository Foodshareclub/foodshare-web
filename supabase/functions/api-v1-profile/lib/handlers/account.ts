import { type HandlerContext, ok } from "../../../_shared/api-handler.ts";
import { ServerError, ValidationError } from "../../../_shared/errors.ts";
import { logger } from "../../../_shared/logger.ts";
import { STORAGE_BUCKETS } from "../../../_shared/storage-constants.ts";
import { getAdminClient } from "../../../_shared/supabase.ts";
import { deleteAvatar } from "./avatar.ts";
import type { QueryParams } from "../schemas.ts";

export async function deleteAccount(ctx: HandlerContext): Promise<Response> {
  const { userId } = ctx;

  if (!userId) {
    throw new ValidationError("Authentication required");
  }

  logger.info("Deleting user", { userId });

  const supabaseAdmin = getAdminClient();

  for (
    const bucket of [
      "avatars",
      STORAGE_BUCKETS.PROFILES,
      STORAGE_BUCKETS.POSTS,
      "post-images",
      "food-images",
      STORAGE_BUCKETS.FORUM,
      STORAGE_BUCKETS.CHALLENGES,
      STORAGE_BUCKETS.ROOMS,
    ]
  ) {
    const storage = supabaseAdmin.storage.from(bucket);
    const folders = [userId];
    for (const folder of folders) {
      const paths: string[] = [];
      const limit = 100;
      for (let offset = 0;; offset += limit) {
        const { data, error } = await storage.list(folder, {
          limit,
          offset,
          sortBy: { column: "name", order: "asc" },
        });
        if (error) {
          if (bucket !== STORAGE_BUCKETS.POSTS && /^bucket not found$/i.test(error.message)) break;
          logger.warn("Account media listing failed", { bucket, error: error.message });
          throw new ServerError("Could not remove account media. Please try again.");
        }
        for (const entry of data) {
          const path = `${folder}/${entry.name}`;
          if (entry.id === null) folders.push(path);
          else paths.push(path);
        }
        if (data.length < limit) break;
      }
      for (let offset = 0; offset < paths.length; offset += limit) {
        const { error } = await storage.remove(paths.slice(offset, offset + limit));
        if (error) {
          logger.warn("Account media removal failed", { bucket, error: error.message });
          throw new ServerError("Could not remove account media. Please try again.");
        }
      }
    }
  }

  // GDPR Art. 17 (t_3498002b): complete the DB-side erasure BEFORE the auth
  // deletion. The pipeline clears the residue the FK cascade cannot reach
  // (no-FK orphan surfaces, NOT NULL NO ACTION telemetry) and issues the
  // erasure receipt. An account-level legal hold refuses here — the auth
  // account is NOT deleted while the hold stands.
  const { data: erasure, error: erasureError } = await supabaseAdmin.rpc("erase_user_data", {
    p_profile_id: userId,
  });
  if (erasureError) {
    logger.error("Erasure pipeline failed", new Error(erasureError.message));
    throw new ServerError("Could not complete account erasure. Please try again.");
  }
  const erasureStatus = (erasure as { status?: string } | null)?.status;
  if (erasureStatus === "held") {
    throw new ValidationError("Account is under legal hold; erasure cannot complete");
  }

  const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(
    userId,
  );

  if (deleteError) {
    logger.error("Failed to delete user", new Error(deleteError.message));
    throw new ValidationError("Failed to delete account. Please try again.");
  }

  logger.info("User deleted successfully", { userId });

  return ok(
    {
      success: true,
      message: "Account deleted successfully",
      deletedUserId: userId,
    },
    ctx,
  );
}

export function handleDelete(
  ctx: HandlerContext<unknown, QueryParams>,
): Promise<Response> {
  if (ctx.query.action === "avatar") {
    return deleteAvatar(ctx);
  }
  if (ctx.query.action === "account") {
    return deleteAccount(ctx);
  }
  throw new ValidationError(
    "Invalid action. Use ?action=avatar or ?action=account",
  );
}
