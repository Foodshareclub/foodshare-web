/**
 * Chat Server Actions — Zod validation schemas
 */

import { z } from "zod";

export const SendMessageSchema = z.object({
  roomId: z.string().uuid("Invalid room ID"),
  text: z.string().min(1, "Message cannot be empty").max(5000, "Message too long"),
  image: z.string().url().optional().nullable(),
  // Idempotency key (t_743b04fa): stable per logical message, carried on
  // every attempt so a replayed send collapses to one row server-side.
  clientMessageId: z.string().uuid().optional().nullable(),
});

export const CreateRoomSchema = z.object({
  postId: z.number().int().positive("Invalid post ID"),
  sharerId: z.string().uuid("Invalid sharer ID"),
});

export const WriteReviewSchema = z.object({
  profileId: z.string().uuid("Invalid profile ID"),
  postId: z.number().int().positive("Invalid post ID"),
  rating: z.number().int().min(1).max(5),
  feedback: z.string().max(2000).optional().default(""),
});

export const AcceptRequestSchema = z.object({
  roomId: z.string().uuid("Invalid room ID"),
});
