/**
 * Scoped machine authentication for the read-only ops API.
 *
 * The token is read from Vault (environment only as the documented fallback).
 * A missing token fails closed with 503 instead of turning the API public; a
 * wrong token is a constant-time 401 that never says which side was wrong.
 */
import { constantTimeEqual } from "../../_shared/internal-auth.ts";
import { getSecret } from "../../_shared/vault.ts";

export type OpsAuthResult =
  | { ok: true; scope: "ops:read" }
  | { ok: false; status: 401 | 403 | 503; code: string; message: string };

const READ_SCOPE = "ops:read";

export async function requireOpsAgent(
  request: Request,
  secret: (name: string) => Promise<string | undefined> = getSecret,
): Promise<OpsAuthResult> {
  const expected = await secret("OPS_AGENT_TOKEN");
  if (!expected) {
    return {
      ok: false,
      status: 503,
      code: "OPS_NOT_CONFIGURED",
      message: "The ops agent token is not configured",
    };
  }

  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  // The token may end in `#scope` to make a wrong-scope credential explicit.
  // A plain token remains read-only for compatibility. The suffix is not a
  // privilege grant: no write route exists in Phase 1; it only prevents an
  // operator from accidentally reusing a future write-scoped credential here.
  const separator = presented.lastIndexOf("#");
  const token = separator >= 0 ? presented.slice(0, separator) : presented;
  const scope = separator >= 0 ? presented.slice(separator + 1) : READ_SCOPE;
  if (!token || !constantTimeEqual(token, expected)) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: "A valid ops agent token is required",
    };
  }

  if (scope !== READ_SCOPE) {
    return {
      ok: false,
      status: 403,
      code: "OPS_SCOPE_REQUIRED",
      message: `The ${READ_SCOPE} scope is required`,
    };
  }

  return { ok: true, scope: READ_SCOPE };
}
