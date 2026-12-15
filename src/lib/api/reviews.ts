/**
 * Reviews API Client
 *
 * Provides functions for calling the api-v1-reviews Edge Function.
 * Used for review operations after food exchanges.
 */

import type { ActionResult } from "@/lib/errors";
import { apiGet, apiPost } from "./client";

// =============================================================================
// Types (match Edge Function schemas)
// =============================================================================

export interface SubmitReviewRequest {
  revieweeId: string;
  postId: number;
  rating: number;
  feedback?: string;
}

export interface ReviewResponse {
  id: string;
  revieweeId: string;
  postId: number;
  reviewerId: string;
  rating: number;
  feedback: string | null;
  createdAt: string;
  reviewer: {
    id: string;
    name: string;
    avatarUrl: string | null;
  } | null;
}

export interface ReviewsListResponse {
  data: ReviewResponse[];
  pagination: {
    total: number;
    hasMore: boolean;
  };
}

// =============================================================================
// API Functions
// =============================================================================

const ENDPOINT = "api-v1-reviews";

/**
 * Get reviews for a user
 */
export async function getReviewsForUserAPI(
  userId: string,
  options?: { cursor?: string; limit?: number },
): Promise<ActionResult<ReviewsListResponse>> {
  return apiGet<ReviewsListResponse>(ENDPOINT, {
    userId,
    cursor: options?.cursor,
    limit: options?.limit,
  });
}

/**
 * Get reviews for a post
 */
export async function getReviewsForPostAPI(
  postId: number,
  options?: { cursor?: string; limit?: number },
): Promise<ActionResult<ReviewsListResponse>> {
  return apiGet<ReviewsListResponse>(ENDPOINT, {
    postId: postId.toString(),
    cursor: options?.cursor,
    limit: options?.limit,
  });
}

/**
 * Submit a review
 */
export async function submitReviewAPI(input: SubmitReviewRequest): Promise<ActionResult<ReviewResponse>> {
  return apiPost<ReviewResponse, SubmitReviewRequest>(ENDPOINT, input);
}

// =============================================================================
// Helpers for Server Actions
// =============================================================================

/**
 * Convert FormData to SubmitReviewRequest
 */
export function formDataToReviewInput(formData: FormData): SubmitReviewRequest {
  return {
    revieweeId: formData.get("profile_id") as string,
    postId: Number(formData.get("post_id")),
    rating: Number(formData.get("reviewed_rating")),
    feedback: (formData.get("feedback") as string) || undefined,
  };
}

// =============================================================================
// Exchange reviews (blind-reveal, room-scoped) — t_b20bf230
//
// Backend contract: foodshare-backend origin/main 54dc8b0b (migration
// 20261215220000). A review is private until BOTH sides submit or the 72h
// window expires (exchange_review_is_revealed RPC); revieweeId is derived
// server-side from the room — never send it, and never send postId with
// roomId (the schema rejects the mix). The public `reviews` table flows
// above stay untouched; this is a separate endpoint mode keyed on roomId.
// =============================================================================

export interface ExchangeReview {
  id: string;
  roomId: string;
  reviewerId: string;
  revieweeId: string;
  rating: number;
  feedback: string | null;
  createdAt: string;
}

export interface ExchangeReviewsResponse {
  items: ExchangeReview[];
  revealed: boolean;
}

export interface SubmitExchangeReviewRequest {
  roomId: string;
  rating: number;
  feedback?: string;
}

/**
 * Get the exchange-review state for a room.
 *
 * Before reveal you see only your own row (≤1); after both sides submit or
 * the 72h window expires you see both. Uncached server-side on purpose.
 */
export async function getExchangeReviewsAPI(roomId: string): Promise<ActionResult<ExchangeReviewsResponse>> {
  return apiGet<ExchangeReviewsResponse>(ENDPOINT, { roomId });
}

/**
 * Submit your side of an exchange review (one per side per room).
 *
 * 409 CONFLICT when you already reviewed this room; 404 when the caller is
 * not a room participant.
 */
export async function submitExchangeReviewAPI(
  input: SubmitExchangeReviewRequest,
): Promise<ActionResult<ExchangeReview>> {
  return apiPost<ExchangeReview, SubmitExchangeReviewRequest>(ENDPOINT, input);
}
