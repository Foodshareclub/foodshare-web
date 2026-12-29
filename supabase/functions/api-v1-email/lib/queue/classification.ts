/**
 * Send-error classification (extracted verbatim from the queue.ts monolith).
 *
 * `isHardBounce` decides per email whether the queue gives up or retries;
 * `getErrorCode` produces the stable `error_code` for grouping. Both decide
 * retry budget spend, which is why the monolith exported them for tests.
 */

// =============================================================================
// Error Classification
// =============================================================================

/**
 * Whether a send error is permanent, so the queue should give up rather than
 * retry.
 *
 * Exported for tests because it is the highest-consequence untestable
 * decision in this file: getting it wrong in one direction gives up on a
 * deliverable email, and in the other retries an address that will never
 * accept mail until the budget is gone. It decides, per email, whether a real
 * person ever receives the message.
 */
export function isHardBounce(error: string): boolean {
  // Order-independent wherever the two halves of a phrase can legitimately
  // appear either way round.
  //
  // `invalid.*email` and `not.*exist` were both written in one order only,
  // which meant a real provider message worded the other way round —
  // "The email address is invalid", "the user no longer exists" — did not
  // match, and was therefore treated as *retryable*. A permanently invalid
  // address was retried until the attempt budget ran out, three provider
  // calls per address per cycle, and only then given up. Getting this
  // backwards in the other direction is worse: it discards deliverable mail
  // on a transient blip. Both directions are pinned in
  // `__tests__/email-queue.test.ts`.
  const hardBouncePatterns = [
    // Both halves anywhere: covers "invalid email", "email is invalid" and
    // "invalid recipient address".
    /(?=.*invalid)(?=.*(?:email|address|recipient))/i,
    // "does not exist", "user not exist", "no longer exists", "doesn't exist".
    /\b(?:does|do|did|doesn't|don't)\s+not\s+exist\b/i,
    /\bnot\s+exist\b/i,
    /\bno\s+longer\s+exist/i,
    /\bmailbox\s+not\s+found\b/i,
    // "user unknown", "unknown user", "unknown recipient".
    /\bunknown\s+(?:user|recipient|address|mailbox)\b/i,
    /\buser\s+unknown\b/i,
    // Enhanced status codes, which are the unambiguous form when present.
    /550[^\d]*5\.1\.1/i,
    /550[^\d]*5\.1\.2/i,
    /\bunsubscrib/i,
    /\bcomplain/i,
    /\bblock(?:ed|ing|list)\b|\bblack\s*list/i,
  ];

  return hardBouncePatterns.some((pattern) => pattern.test(error));
}

/**
 * A short, stable classification for `error_code`, so a dashboard can group
 * on it without depending on any provider's wording. Exported for the same
 * reason as `isHardBounce`.
 */
export function getErrorCode(error: string): string {
  const smtpMatch = error.match(/\b(4\d{2}|5\d{2})\b/);
  if (smtpMatch) return smtpMatch[1];

  if (/timeout/i.test(error)) return "TIMEOUT";
  if (/rate.*limit/i.test(error)) return "RATE_LIMIT";
  if (/auth/i.test(error)) return "AUTH_ERROR";
  if (/bounce/i.test(error)) return "BOUNCED";
  if (/invalid.*email/i.test(error)) return "INVALID_EMAIL";

  return "UNKNOWN";
}
