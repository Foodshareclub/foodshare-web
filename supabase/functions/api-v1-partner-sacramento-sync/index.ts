import { createAPIHandler } from "../_shared/api-handler.ts";
import { logger } from "../_shared/logger.ts";
import { requireServiceAuth } from "../_shared/service-auth.ts";
import { fetchDirectory } from "./notion.ts";

Deno.serve(createAPIHandler({
  service: "api-v1-partner-sacramento-sync",
  version: "1.0.0",
  requireAuth: false,
  csrf: false,
  rateLimit: { limit: 6, windowMs: 60_000, keyBy: "ip" },
  routes: {
    GET: {
      handler: async ({ request }) => {
        requireServiceAuth(request);
        if (new URL(request.url).searchParams.get("mode") === "live") {
          return Response.json({ outcome: "publication_unavailable" }, { status: 409 });
        }
        try {
          const sites = await fetchDirectory();
          return Response.json({ outcome: "ok", mode: "preview", sites });
        } catch (error) {
          logger.warn("Sacramento pantry directory preview failed", {
            reason: error instanceof Error ? error.message : String(error),
          });
          return Response.json({ outcome: "directory_unavailable" }, { status: 502 });
        }
      },
    },
  },
}));
