/**
 * Reviews Schemas (using shared validation constants from Swift FoodshareCore)
 *
 * Extracted from `api-v1-reviews/index.ts` — no changes.
 */

import { positiveIntSchema, uuidSchema, z } from "../../_shared/schemas/common.ts";
import { REVIEW } from "../../_shared/validation-rules.ts";

export const submitReviewSchema = z.object({
  // Two modes, discriminated by roomId:
  //  - exchange mode (roomId set): reviewee is DERIVED server-side from the
  //    room's participants; revieweeId/postId must be absent.
  //  - post mode (legacy): revieweeId + postId required.
  revieweeId: uuidSchema.optional(),
  postId: positiveIntSchema.optional(),
  roomId: uuidSchema.optional(),
  rating: z.number().int().min(REVIEW.rating.min).max(REVIEW.rating.max),
  feedback: z.string().max(REVIEW.comment.maxLength).optional(),
}).superRefine((body, ctx) => {
  if (body.roomId) {
    if (body.revieweeId || body.postId) {
      ctx.addIssue({
        code: "custom",
        message: "roomId mode does not accept revieweeId or postId",
        path: ["roomId"],
      });
    }
    return;
  }
  if (!body.revieweeId || !body.postId) {
    ctx.addIssue({
      code: "custom",
      message: "postId and revieweeId are required when roomId is absent",
      path: ["postId"],
    });
  }
});

export const querySchema = z.object({
  userId: uuidSchema.optional(),
  postId: z.string().optional(),
  roomId: uuidSchema.optional(),
  cursor: z.string().optional(),
  limit: z.string().optional(),
});

export type SubmitReviewBody = z.infer<typeof submitReviewSchema>;
export type QueryParams = z.infer<typeof querySchema>;
