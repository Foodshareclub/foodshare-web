/**
 * Read-only ops API for Hermes agents.
 *
 * `OPS_API_ENABLED` is off unless explicitly set to true/1. When enabled, the
 * API accepts a scoped agent token from Vault and exposes status, normalized
 * Logflare events and one bounded request context. There are no write routes.
 */
import { createAPIHandler } from "../_shared/api-handler.ts";
import { getSecret } from "../_shared/vault.ts";
import { requireOpsAgent } from "./lib/auth.ts";
import { loadConfig } from "./lib/config.ts";
import { getStatus } from "./lib/status.ts";
import { type LogFilters, queryLogflare } from "./lib/logs.ts";
import { createOpsHandlers } from "./lib/handlers.ts";
import { OpsError } from "./lib/errors.ts";

const config = loadConfig();

async function queryLogs(filters: LogFilters) {
  const token = await getSecret("LOGFLARE_PRIVATE_ACCESS_TOKEN") ??
    await getSecret("LOGFLARE_PUBLIC_ACCESS_TOKEN");
  if (!token) {
    throw new OpsError(
      "OPS_LOGS_NOT_CONFIGURED",
      503,
      "The log store token is not configured",
    );
  }
  return await queryLogflare(filters, {
    url: config.logflareUrl,
    token,
    source: config.logflareSource,
    fetchLimit: config.fetchLimit,
    timeoutMs: config.logflareTimeoutMs,
  });
}

const handlers = createOpsHandlers({
  config,
  authenticate: requireOpsAgent,
  queryLogs,
  getStatus: () => getStatus({ config }),
});

Deno.serve(createAPIHandler({
  service: "ops-v1",
  version: "1",
  requireAuth: false,
  skipOptionalAuth: true,
  csrf: false,
  rateLimit: { limit: 60, windowMs: 60_000, keyBy: "ip" },
  routes: {
    GET: { handler: handlers.handleGet },
  },
}));
