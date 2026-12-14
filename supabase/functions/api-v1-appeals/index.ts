/**
 * Appeals API v1 — the public remedy path for enforcement actions.
 *
 * T&S playbook P1 (gap G3): every moderation action carries a remedy path.
 * This function is the single write path into the `appeals` table:
 *
 * - POST /  file an appeal (public; anonymous appellants allowed)
 *
 * Public by design — an appellant whose account was closed must still be able
 * to appeal, so auth is not the gate. Abuse control is layered: IP rate limit
 * (5/hour, distributed, fails closed), honeypot field, schema bounds mirroring
 * the table CHECKs, and a required contact email on the anonymous path. The
 * table itself has no client-facing INSERT policy; writes go through the
 * service-role client inside the handler.
 *
 * @module api-v1-appeals
 * @version 1.0.0
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import { submitAppealSchema } from "./lib/schemas.ts";
import { handlePost } from "./lib/handlers/submit.ts";

Deno.serve(createAPIHandler({
  service: "api-v1-appeals",
  version: "1.0.0",
  requireAuth: false,
  // CSRF defaults (origin check) stay on: server-to-server and app callers
  // send no Origin and pass; a cross-site browser form-post does not.
  rateLimit: {
    limit: 5,
    windowMs: 3_600_000,
    keyBy: "ip",
    distributed: true,
  },
  routes: {
    POST: {
      schema: submitAppealSchema,
      handler: handlePost,
    },
  },
}));
