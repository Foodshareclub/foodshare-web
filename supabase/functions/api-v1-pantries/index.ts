import { createAPIHandler } from "../_shared/api-handler.ts";
import { createHealthHandler } from "../_shared/health-handler.ts";
import { ok } from "../_shared/handler/responses.ts";
import { z } from "../_shared/schemas/common.ts";
import { listProducts } from "../_shared/product-list.ts";
import { listQuerySchema } from "../_shared/product-list-query.ts";

const service = "api-v1-pantries";
const version = "1.0.0";
const health = createHealthHandler(service, version);
const querySchema = listQuerySchema.and(z.object({
  view: z.enum(["nearby", "directory"]).optional(),
  radiusMeters: z.coerce.number().positive().max(805000).optional(),
  cursorDistance: z.coerce.number().nonnegative().optional(),
  cursorId: z.coerce.number().int().positive().optional(),
})).refine(
  ({ view, lat, lng, radiusMeters, cursorDistance, cursorId }) =>
    view !== "nearby" || (lat !== undefined && lng !== undefined && radiusMeters !== undefined &&
      (cursorDistance === undefined) === (cursorId === undefined)),
  "Nearby pantry reads require coordinates, a radius and a complete cursor when supplied",
);

Deno.serve(createAPIHandler({
  service,
  version,
  requireAuth: false,
  routes: {
    GET: {
      querySchema,
      handler: async (ctx) => {
        if (new URL(ctx.request.url).pathname.endsWith("/health")) return health(ctx);
        const { view, radiusMeters, cursorDistance, cursorId, ...query } = ctx.query;
        const limit = Math.max(1, Math.min(100, Math.trunc(Number(query.limit)) || 21));
        if (view === "directory") {
          let posts = ctx.supabase.from("posts_with_location").select("*")
            .eq("post_type", "pantry").eq("is_active", true).not("location_json", "is", null);
          if (query.cursor && /^\d+$/.test(query.cursor)) {
            posts = posts.lt("id", Number(query.cursor));
          }
          if (query.q?.trim()) {
            const pattern = query.q.trim().replace(/[\\%_]/g, "\\$&");
            posts = posts.ilike("post_name", `%${pattern}%`);
          }
          const { data, error } = await posts.order("id", { ascending: false }).limit(limit);
          if (error) throw error;
          return ok(data ?? [], ctx);
        }
        if (view !== "nearby") {
          return await listProducts({ ...ctx, query: { ...query, postType: "pantry" } });
        }
        const { data, error } = await ctx.supabase.rpc("get_nearby_posts", {
          user_lat: Number(query.lat),
          user_lng: Number(query.lng),
          radius_meters: radiusMeters,
          post_type_filter: "pantry",
          cursor_distance: cursorDistance ?? null,
          cursor_id: cursorId ?? null,
          page_limit: limit,
        });
        if (error) throw error;
        const nearby: Array<{ id: number }> = data ?? [];
        if (nearby.length === 0) return ok(nearby, ctx);

        // Use the same public projection as the directory, which attaches the
        // database-managed donation card to each partner listing's metadata.
        const { data: listings, error: metadataError } = await ctx.supabase
          .from("posts_with_location").select("id, metadata")
          .eq("post_type", "pantry").eq("is_active", true)
          .in("id", nearby.map(({ id }) => id));
        if (metadataError) throw metadataError;
        const metadataById = new Map((listings ?? []).map(({ id, metadata }) => [id, metadata]));
        return ok(
          nearby.map((post) => ({
            ...post,
            metadata: metadataById.get(post.id) ?? null,
          })),
          ctx,
        );
      },
    },
  },
}));
