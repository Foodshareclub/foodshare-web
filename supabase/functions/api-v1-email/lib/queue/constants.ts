/**
 * Queue tuning constants (extracted verbatim from the queue.ts monolith).
 *
 * Shared by the processing loop and the automation claim, so they live in
 * their own module rather than being duplicated or re-exported through a
 * consumer.
 */

/**
 * Attempts before a queued email is abandoned.
 *
 * Matches `mark_email_as_failed`, which gives up once `retry_count >= 2`.
 * The old claim filtered `retry_count < 3`, but a row at 2 is already
 * `failed` and was never claimable, so 3 was unreachable — one predicate for
 * both ends of the lifecycle is the fix.
 */
export const MAX_ATTEMPTS = 2;

/**
 * A claimed email left in `processing` longer than this is assumed to belong
 * to a trigger that died mid-send.
 *
 * 15 minutes, comfortably longer than a provider round trip for a batch of
 * 50, so a slow send is never mistaken for a dead one — recovering early is a
 * duplicate send.
 */
export const STALE_CLAIM_SECONDS = 900;
