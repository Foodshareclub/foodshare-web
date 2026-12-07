/** Read-only HTTP routing for the ops API. */
import type { HandlerContext } from "../../_shared/api-handler.ts";
import { logger } from "../../_shared/logger.ts";
import type { OpsAuthResult } from "./auth.ts";
import type { OpsConfig } from "./config.ts";
import { asOpsError, OpsError } from "./errors.ts";
import { type LogFilters, type LogQueryResult, parseLogFilters, REQUEST_ID_RE } from "./logs.ts";
import type { OpsStatus } from "./status.ts";

export interface OpsHandlerDeps {
  config: OpsConfig;
  authenticate: (request: Request) => Promise<OpsAuthResult>;
  queryLogs: (filters: LogFilters) => Promise<LogQueryResult>;
  getStatus: () => Promise<OpsStatus>;
  getRequestStatus?: () => Promise<OpsStatus>;
  now?: () => Date;
}

interface Envelope {
  summary: string;
  data: unknown;
  evidence: Record<string, string>;
  truncated: boolean;
  next_cursor: string | null;
  request_id: string;
}

function response(body: unknown, status: number, ctx: HandlerContext): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...ctx.corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      "X-Ops-Read-Only": "true",
      "X-Request-Id": ctx.ctx.requestId,
    },
  });
}

function errorResponse(
  ctx: HandlerContext,
  status: number,
  code: string,
  message: string,
): Response {
  return response({ error: { code, message }, request_id: ctx.ctx.requestId }, status, ctx);
}

function envelope(
  summary: string,
  data: unknown,
  evidence: Record<string, string>,
  truncated: boolean,
  requestId: string,
): Envelope {
  return { summary, data, evidence, truncated, next_cursor: null, request_id: requestId };
}

function routePath(request: Request): string {
  const pathname = new URL(request.url).pathname;
  const marker = "/ops-v1";
  const at = pathname.indexOf(marker);
  const suffix = at >= 0 ? pathname.slice(at + marker.length) : pathname;
  const normalized = suffix.replace(/\/+$/, "");
  return normalized || "/";
}

function evidence(config: OpsConfig): Record<string, string> {
  return {
    studio_logs: `${config.evidence.studio}/project/default/logs`,
    grafana: config.evidence.grafana,
  };
}

/** Build the GET handler with injectable dependencies for tests. */
export function createOpsHandlers(deps: OpsHandlerDeps): {
  handleGet: (ctx: HandlerContext) => Promise<Response>;
} {
  const now = deps.now ?? (() => new Date());

  async function handleGet(ctx: HandlerContext): Promise<Response> {
    const route = routePath(ctx.request);

    if (route === "/health") {
      return response(
        {
          status: deps.config.enabled ? "ok" : "disabled",
          enabled: deps.config.enabled,
          read_only: true,
          version: "1",
          request_id: ctx.ctx.requestId,
        },
        200,
        ctx,
      );
    }

    if (!deps.config.enabled) {
      return errorResponse(ctx, 503, "OPS_DISABLED", "The ops API is disabled");
    }

    const auth = await deps.authenticate(ctx.request);
    if (!auth.ok) return errorResponse(ctx, auth.status, auth.code, auth.message);
    logger.debug("Ops request authorized", { scope: auth.scope });

    try {
      if (route === "/status") {
        const status = await deps.getStatus();
        const summary = `FoodShare backend is ${status.health} at revision ${
          status.revision ?? "unknown"
        }`;
        return response(
          envelope(summary, status, evidence(deps.config), false, ctx.ctx.requestId),
          200,
          ctx,
        );
      }

      if (route === "/logs") {
        const filters = parseLogFilters(new URL(ctx.request.url).searchParams, deps.config, now());
        const result = await deps.queryLogs(filters);
        const summary =
          `${result.events.length} normalized event(s) from ${result.source} (${result.window.since} to ${result.window.until})`;
        return response(
          envelope(
            summary,
            result,
            evidence(deps.config),
            result.truncated,
            ctx.ctx.requestId,
          ),
          200,
          ctx,
        );
      }

      const requestMatch = route.match(/^\/requests\/([^/]+)$/);
      if (requestMatch) {
        let requestId: string;
        try {
          requestId = decodeURIComponent(requestMatch[1]);
        } catch {
          return errorResponse(
            ctx,
            400,
            "INVALID_REQUEST_ID",
            "request_id is not valid URL encoding",
          );
        }
        if (!REQUEST_ID_RE.test(requestId)) {
          return errorResponse(ctx, 400, "INVALID_REQUEST_ID", "request_id has an invalid shape");
        }
        const until = now();
        const since = new Date(until.getTime() - deps.config.maxWindowMs);
        const result = await deps.queryLogs({
          request_id: requestId,
          since,
          until,
          limit: 100,
        });
        const status = await (deps.getRequestStatus ?? deps.getStatus)();
        const summary = result.events.length === 0 && result.truncated
          ? `No events found in the bounded log scan for request ${requestId}; logs are truncated, so absence is not proven; estate is ${status.health}`
          : `${result.events.length} event(s) for request ${requestId}; estate is ${status.health}`;
        return response(
          envelope(
            summary,
            {
              request_id: requestId,
              events: result.events,
              scanned: result.scanned,
              logs_truncated: result.truncated,
              status,
              incident: null,
              incidents_available: false,
            },
            evidence(deps.config),
            result.truncated,
            ctx.ctx.requestId,
          ),
          200,
          ctx,
        );
      }

      return errorResponse(ctx, 404, "NOT_FOUND", "Unknown ops route");
    } catch (error) {
      const opsError = asOpsError(error);
      if (!(error instanceof OpsError)) {
        logger.error(
          "Ops API request failed",
          error instanceof Error ? error : { error: String(error) },
          { route },
        );
      }
      return errorResponse(ctx, opsError.status, opsError.code, opsError.message);
    }
  }

  return { handleGet };
}
