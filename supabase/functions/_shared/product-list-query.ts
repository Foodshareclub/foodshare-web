import { uuidSchema, z } from "./schemas/common.ts";

export const coordinateString = (min: number, max: number) =>
  z.string().refine(
    (value) =>
      value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= min &&
      Number(value) <= max,
    "Invalid coordinate",
  );

export const listQuerySchema = z.object({
  mode: z.enum(["feed", "search"]).optional(),
  q: z.string().max(200).optional(),
  sortBy: z.enum(["distance", "newest", "oldest", "popular"]).optional(),
  availableOnly: z.enum(["true", "false"]).optional(),
  arrangedOnly: z.enum(["true", "false"]).optional(),
  offset: z.string().regex(/^\d+$/).optional(),
  id: z.string().optional(),
  include: z.string().optional(), // e.g., "owner,related"
  postType: z.enum([
    "pantry",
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
  ]).optional(),
  categoryId: z.string().regex(/^[1-9]\d*$/).optional(),
  lat: coordinateString(-90, 90).optional(),
  lng: coordinateString(-180, 180).optional(),
  radius: z.string().optional(),
  radiusKm: z.string().optional(), // alias for radius (feed compat)
  cursor: z.string().optional(),
  limit: z.string().optional(),
  userId: uuidSchema.optional(),
}).refine((query) => (query.lat === undefined) === (query.lng === undefined), {
  message: "Latitude and longitude must be provided together",
}).refine(
  (query) => query.lat === undefined || query.cursor === undefined || /^\d+$/.test(query.cursor),
  {
    message: "Nearby cursor must be a non-negative offset",
  },
);

export type ListQuery = z.infer<typeof listQuerySchema>;
