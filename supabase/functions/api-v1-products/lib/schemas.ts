/**
 * Product API v1 Schemas
 */

import { datetimeSchema, positiveIntSchema, z } from "../../_shared/schemas/common.ts";
import { latitudeSchema, longitudeSchema } from "../../_shared/schemas/geo.ts";
import { coordinateString } from "../../_shared/product-list-query.ts";
import { LISTING } from "../../_shared/validation-rules.ts";

export const postTypeSchema = z.enum([
  "food",
  "thing",
  "borrow",
  "wanted",
  "foodbank",
  "fridge",
  "zerowaste",
  "vegan",
  "organisation",
  "volunteer",
  "challenge",
  "forum",
]);

/**
 * The nine major allergens (t_cbde6ef3). Closed vocabulary — the database
 * enforces the same set with `posts_allergens_check`, so the API rejects
 * unknown tokens before the insert instead of letting Postgres raise.
 */
export const allergenSchema = z.enum([
  "milk",
  "egg",
  "fish",
  "shellfish",
  "treenut",
  "wheat",
  "peanut",
  "soy",
  "sesame",
]);

export const allergensSchema = z.array(allergenSchema).max(9);

// Cross-contact traces ("may contain") — same closed nine-allergen vocabulary.
export const mayContainSchema = z.array(allergenSchema).max(9);
// "Uncertain ingredients" flag for mixed prepared foods.
export const ingredientsUncertainSchema = z.boolean();

export const createProductSchema = z.object({
  title: z.string().min(LISTING.title.minLength).max(LISTING.title.maxLength),
  description: z.string().max(LISTING.description.maxLength).optional(),
  images: z.array(z.url()).max(3).default([]),
  postType: postTypeSchema,
  categoryMode: z.enum(["auto", "manual"]).optional(),
  latitude: latitudeSchema.optional(),
  longitude: longitudeSchema.optional(),
  pickupAddress: z.string().max(500).optional(),
  pickupTime: z.string().max(200).optional(),
  transportation: z.string().max(500).optional(),
  condition: z.string().max(200).optional(),
  categoryId: positiveIntSchema.optional(),
  expiresAt: datetimeSchema.optional(),
  // Food-safety fields (t_ca445aa1): date-only semantics, ISO YYYY-MM-DD.
  preparedAt: z.iso.date().optional(),
  useBy: z.iso.date().optional(),
  storageInstructions: z.string().max(2000).optional(),
  allergens: allergensSchema.optional(),
  mayContain: mayContainSchema.optional(),
  ingredientsUncertain: ingredientsUncertainSchema.optional(),
  // AI Act Art. 50 disclosure (t_3fdc6f25): true when the description was
  // produced with an AI drafting assist. Persisted as
  // metadata.ai_description_assisted; absence = not AI-assisted.
  descriptionAiAssisted: z.boolean().optional(),
}).refine((body) => (body.latitude === undefined) === (body.longitude === undefined), {
  message: "Latitude and longitude must be provided together",
}).refine(
  (body) =>
    body.preparedAt === undefined || body.useBy === undefined || body.useBy >= body.preparedAt,
  { message: "useBy must not be earlier than preparedAt", path: ["useBy"] },
);

export const updateProductSchema = z.object({
  postType: postTypeSchema.optional(),
  title: z.string().min(LISTING.title.minLength).max(LISTING.title.maxLength)
    .optional(),
  description: z.string().max(LISTING.description.maxLength).optional(),
  images: z.array(z.url()).max(3).optional(),
  pickupAddress: z.string().max(500).optional(),
  pickupTime: z.string().max(200).optional(),
  categoryId: positiveIntSchema.optional(),
  expiresAt: datetimeSchema.optional(),
  isActive: z.boolean().optional(),
  // Food-safety fields (t_ca445aa1). Ordering against stored dates is checked
  // in the handler; the schema only validates the shapes present in the body.
  preparedAt: z.iso.date().optional(),
  useBy: z.iso.date().optional(),
  storageInstructions: z.string().max(2000).optional(),
  // Omitted = leave unchanged; an empty array explicitly clears the set.
  allergens: allergensSchema.optional(),
  mayContain: mayContainSchema.optional(),
  ingredientsUncertain: ingredientsUncertainSchema.optional(),
  // AI Act Art. 50 disclosure (t_3fdc6f25). Omitted = leave unchanged;
  // true marks the stored description AI-assisted, false clears the mark.
  descriptionAiAssisted: z.boolean().optional(),
  version: positiveIntSchema.max(Number.MAX_SAFE_INTEGER), // Required for optimistic locking
}).refine(
  (body) =>
    body.preparedAt === undefined || body.useBy === undefined || body.useBy >= body.preparedAt,
  { message: "useBy must not be earlier than preparedAt", path: ["useBy"] },
);

// Search is intentionally strict: unsupported filters must not silently disappear.
export const listingSearchQuerySchema = z.object({
  mode: z.literal("search"),
  q: z.string().trim().max(200).optional(),
  lat: coordinateString(-90, 90),
  lng: coordinateString(-180, 180),
  radiusKm: coordinateString(0.1, 100),
  categoryId: z.string().regex(/^[1-9]\d*$/).optional(),
  postType: z.enum([...postTypeSchema.options, "pantry"]).optional(),
  availableOnly: z.enum(["true", "false"]).default("true"),
  arrangedOnly: z.enum(["true", "false"]).default("false"),
  sortBy: z.enum(["distance", "newest", "oldest", "popular"]).default("distance"),
  limit: z.string().regex(/^[1-9]\d*$/).refine((v) => Number(v) <= 100).default("50"),
  offset: z.string().regex(/^\d+$/).refine((v) => Number.isSafeInteger(Number(v))).default("0"),
}).strict().refine((q) => q.availableOnly !== "true" || q.arrangedOnly !== "true", {
  message: "Available-only and arranged-only cannot both be selected",
});

export type ListingSearchQuery = z.infer<typeof listingSearchQuerySchema>;

export type CreateProductBody = z.infer<typeof createProductSchema>;
export type UpdateProductBody = z.infer<typeof updateProductSchema>;
export { type ListQuery, listQuerySchema } from "../../_shared/product-list-query.ts";

export const mutationQuerySchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/).refine(
    (id) => Number.isSafeInteger(Number(id)),
    "Invalid product ID",
  ),
});
