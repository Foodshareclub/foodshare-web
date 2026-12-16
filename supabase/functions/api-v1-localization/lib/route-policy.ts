/**
 * Localization POST authorization.
 *
 * The router used to dispatch every POST handler with `requireAuth: false`,
 * so an anonymous caller could drain the translation queue, run LLM backfills,
 * or write another user's locale cache. Keep the public read/translate
 * endpoints public; every internal job needs the service credential.
 *
 * `sync-to-redis` is special: the database trigger already sends the
 * service-role key, while a direct client must prove it owns the `userId` in
 * the body.
 */

import type { HandlerContext } from "../../_shared/api-handler.ts";
import { ForbiddenError } from "../../_shared/errors.ts";
import { requireServiceAuth, verifyServiceAuth } from "../../_shared/service-auth.ts";

/**
 * Rebuild the request the localized handlers expect from the body the shared
 * factory already parsed. The factory consumes the original stream for
 * validation, and every localization POST handler reads `req.json()` again;
 * without this the handler fails with "Body already consumed". The body is
 * re-serialized only for the handler, never for signature verification.
 */
export function rebuildHandlerRequest(
  request: Request,
  body: unknown,
): Request {
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Request(request.url, {
    method: request.method,
    headers,
    body: JSON.stringify(body ?? {}),
  });
}

/** Safe for anonymous clients: read cached translations and translate text. */
export const PUBLIC_POST_ROUTES: ReadonlySet<string> = new Set([
  "translate",
  "translate-content",
  "get-translations",
]);

/** Internal jobs and admin writes. */
export const SERVICE_POST_ROUTES: ReadonlySet<string> = new Set([
  "prewarm",
  "translate-batch",
  "ui-batch-translate",
  "update",
  "backfill-posts",
  "backfill-challenges",
  "backfill-forum-posts",
  "process-queue",
  "generate-infoplist-strings",
]);

/** A user may sync only their own locale; the DB trigger uses the service key. */
export const USER_BOUND_POST_ROUTES: ReadonlySet<string> = new Set([
  "sync-to-redis",
]);

function requestedUserId(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = (body as Record<string, unknown>).userId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function authorizeLocalizationPost(
  ctx: Pick<HandlerContext, "request" | "userId" | "body">,
  subPath: string,
): void {
  if (PUBLIC_POST_ROUTES.has(subPath)) return;

  if (USER_BOUND_POST_ROUTES.has(subPath)) {
    if (verifyServiceAuth(ctx.request)) return;
    if (ctx.userId && requestedUserId(ctx.body) === ctx.userId) return;
    throw new ForbiddenError(
      "Service credential or a matching signed-in user is required",
    );
  }

  if (SERVICE_POST_ROUTES.has(subPath)) {
    requireServiceAuth(ctx.request);
    return;
  }

  // Unknown route: leave it to the router's 404 rather than turning an
  // unknown path into an auth probe.
}
