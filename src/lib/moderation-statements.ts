/**
 * DSA statement-of-reasons constants and builders for direct-mode admin
 * enforcement (public.moderation_actions.statement_of_reasons).
 *
 * Text must match the backend edge handlers verbatim
 * (foodshare-backend supabase/functions/api-v1-admin/lib/listings.ts).
 *
 * Floor comparisons use code-point counts (`[...str].length`) to match the
 * DB CHECK `char_length` semantics: JS `.length` counts UTF-16 code units,
 * so a 5-9 astral-plane-char reason would pass a UTF-16 floor and then be
 * rejected by the CHECK, losing the statement row (review note on t_fa914223).
 */

export const STATEMENT_HIDDEN =
  "Your listing was hidden by a moderator pending review. You can appeal this decision - see the appeal link in your notification.";

export const STATEMENT_REMOVED =
  "Your listing was removed by a moderator. You can appeal this decision - see the appeal link in your notification.";

export const STATEMENT_REACTIVATED = "Your listing was restored after review.";

/**
 * Moderator reason when it meets the DB floor (10 code points, not UTF-16
 * units), else the standardized fallback. Mirrors the edge `statementOr`.
 */
export function statementOr(
  reason: string | undefined,
  fallback: string,
): string {
  const trimmed = reason?.trim();
  return trimmed && [...trimmed].length >= 10 ? trimmed : fallback;
}

/**
 * Ban statement: raw reason when it meets the floor, else the suspension
 * prefix carrying the moderator note. Mirrors the edge `recordBanStatement`.
 */
export function banStatement(reason: string): string {
  const trimmed = reason.trim();
  return [...trimmed].length >= 10
    ? trimmed
    : `Account suspension. Moderator note: ${trimmed}`;
}
