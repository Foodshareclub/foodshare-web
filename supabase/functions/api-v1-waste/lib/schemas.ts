/**
 * Request schemas for api-v1-waste.
 *
 * Validates the fields the food-waste log records: food item name, category,
 * weight (lbs), cost (USD), primary discard reason and the date thrown away.
 */

import { z } from "zod";

import { WASTE_CATEGORIES, WASTE_REASONS } from "./constants.ts";

/** YYYY-MM-DD, matching the `discard_date` column type */
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    );
  }, "date must be a valid calendar date");

export const createWasteEntrySchema = z.object({
  foodName: z.string().trim().min(1, "foodName is required").max(200),
  category: z.enum(WASTE_CATEGORIES),
  weight: z.number().positive("weight must be greater than zero").max(10000),
  cost: z.number().nonnegative("cost must not be negative").max(100000),
  reason: z.enum(WASTE_REASONS),
  date: dateSchema,
});

export type CreateWasteEntryBody = z.infer<typeof createWasteEntrySchema>;

export const listWasteQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

export type ListWasteQuery = z.infer<typeof listWasteQuerySchema>;

export const deleteWasteQuerySchema = z.object({
  id: z.string().uuid("id must be a uuid"),
});

export type DeleteWasteQuery = z.infer<typeof deleteWasteQuerySchema>;
