import { z } from "../../_shared/schemas/common.ts";

export const dsarRequestSchema = z.object({
  notes: z.string().max(2000).optional(),
});
