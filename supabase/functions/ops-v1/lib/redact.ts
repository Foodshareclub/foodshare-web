/**
 * Redaction for log content returned to an agent.
 *
 * Source-side redaction is still the primary control. This is the second pass:
 * other containers and old events may not have used the shared logger, so log
 * lines are treated as untrusted input. Stack traces and arbitrary metadata are
 * dropped rather than guessed at.
 */

const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const KNOWN_KEY = /\b(?:sk|pk|rk)[_-][A-Za-z0-9_-]{8,}\b/g;
const QUERY_SECRET =
  /([?&](?:token|key|secret|password|access_token|refresh_token|client_secret)=)[^&\s]+/gi;
const KEY_VALUE_SECRET =
  /\b(password|passwd|token|secret|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key|credential)\s*[:=]\s*(?!Bearer\b)[^&\s,;]+/gi;
// deno-lint-ignore no-control-regex -- stripping terminal escapes is the point
const ANSI = /\u001b\[[0-9;]*m/g;
// C0 controls other than tab/newline/carriage return, plus DEL.
// deno-lint-ignore no-control-regex -- control characters are the thing being stripped
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export const MAX_MESSAGE_CHARS = 2_000;

export function redactText(
  value: string,
  maxChars = MAX_MESSAGE_CHARS,
): string {
  return value
    .replace(ANSI, "")
    .replace(CONTROL, "")
    .replace(/\r\n?|\n/g, " ")
    .replace(BEARER, "Bearer [REDACTED]")
    .replace(KNOWN_KEY, "[REDACTED]")
    .replace(QUERY_SECRET, "$1[REDACTED]")
    .replace(KEY_VALUE_SECRET, "$1=[REDACTED]")
    .slice(0, maxChars);
}

/** Keep only scalar/plain metadata fields that are useful to an operator. */
export function selectHttp(
  value: unknown,
): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ["method", "route", "path", "status_code", "statusCode"]) {
    const field = source[key];
    if (typeof field === "string") out[key] = redactText(field, 200);
    else if (typeof field === "number") out[key] = field;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function selectError(
  value: unknown,
): { name?: string; message?: string; code?: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const source = value as Record<string, unknown>;
  const out: { name?: string; message?: string; code?: string } = {};
  for (const key of ["name", "message", "code"] as const) {
    const field = source[key];
    if (typeof field === "string") out[key] = redactText(field, 500);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
