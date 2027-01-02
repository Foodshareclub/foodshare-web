"use server";

import { trackEvent } from "@/app/actions/analytics";
import { formDataToReviewInput, submitReviewAPI } from "@/lib/api/reviews";
import { invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { USE_EDGE_FUNCTIONS_FOR_REVIEWS, verifyAuth } from "./helpers";
import { WriteReviewSchema } from "./schemas";
import { revalidatePath } from "next/cache";

/**
 * Write a review for a food sharing exchange
 */
export async function writeReview(formData: FormData): Promise<ServerActionResult<void>> {
  try {
    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    // Parse and validate form data
    const rawData = {
      profileId: formData.get("profile_id") as string,
      postId: Number(formData.get("post_id")),
      rating: Number(formData.get("reviewed_rating")),
      feedback: (formData.get("feedback") as string) || "",
    };

    const validated = WriteReviewSchema.safeParse(rawData);
    if (!validated.success) {
      const firstError = validated.error.issues[0];
      return serverActionError(firstError.message, "VALIDATION_ERROR");
    }

    // Prevent self-review
    if (validated.data.profileId === user.id) {
      return serverActionError("You cannot review yourself", "VALIDATION_ERROR");
    }

    // ==========================================================================
    // Edge Function Path (when enabled)
    // ==========================================================================
    if (USE_EDGE_FUNCTIONS_FOR_REVIEWS) {
      const input = formDataToReviewInput(formData);
      const result = await submitReviewAPI(input);

      if (result.success) {
        invalidateTag(CACHE_TAGS.PROFILES);
        invalidateTag(CACHE_TAGS.PROFILE(validated.data.profileId));
        revalidatePath("/profile");

        await trackEvent("Review Left", {
          postId: validated.data.postId,
          rating: validated.data.rating,
          reviewerId: user.id,
          targetProfileId: validated.data.profileId,
        });

        return successVoid();
      }

      return result as ServerActionResult<void>;
    }

    // ==========================================================================
    // Direct Supabase Path (fallback)
    // ==========================================================================

    const { error } = await supabase.from("reviews").insert({
      profile_id: validated.data.profileId,
      post_id: validated.data.postId,
      reviewed_rating: validated.data.rating,
      feedback: validated.data.feedback,
      reviewer_id: user.id,
    });

    if (error) {
      if (error.code === "23505") {
        return serverActionError("You have already reviewed this exchange", "CONFLICT");
      }
      console.error("Failed to write review:", error);
      return serverActionError(error.message, "DATABASE_ERROR");
    }

    invalidateTag(CACHE_TAGS.PROFILES);
    invalidateTag(CACHE_TAGS.PROFILE(validated.data.profileId));
    revalidatePath("/profile");

    // Track analytics
    await trackEvent("Review Left", {
      postId: validated.data.postId,
      rating: validated.data.rating,
      reviewerId: user.id,
      targetProfileId: validated.data.profileId,
    });

    return successVoid();
  } catch (error) {
    console.error("Failed to write review:", error);
    return serverActionError("Failed to submit review", "UNKNOWN_ERROR");
  }
}
