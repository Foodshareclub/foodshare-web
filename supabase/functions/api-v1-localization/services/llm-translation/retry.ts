/**
 * Retry budget to limit cascading retries, plus request-deadline
 * checks (extracted from llm-translation.ts).
 */

import type { RetryBudget } from "./types.ts";

import { TranslationError, TranslationErrorCode } from "./types.ts";

import type { StructuredLogger } from "./structured-logger.ts";

export class RetryBudgetTracker {
  private retryBudget: RetryBudget = {
    remaining: 20,

    windowStart: Date.now(),

    windowMs: 60000, // Per minute

    maxRetries: 20,
  };

  /**
   * Check if retry budget allows another retry
   */
  canRetry(logger: StructuredLogger): boolean {
    const now = Date.now();
    if (now - this.retryBudget.windowStart > this.retryBudget.windowMs) {
      // Reset window
      this.retryBudget = {
        remaining: this.retryBudget.maxRetries,
        windowStart: now,
        windowMs: this.retryBudget.windowMs,
        maxRetries: this.retryBudget.maxRetries,
      };
      logger.debug("retry_budget_reset", {
        remaining: this.retryBudget.remaining,
      });
    }
    return this.retryBudget.remaining > 0;
  }

  /**
   * Consume a retry from the budget
   */
  consumeRetry(): void {
    this.retryBudget.remaining = Math.max(0, this.retryBudget.remaining - 1);
  }

  getRemaining(): number {
    return this.retryBudget.remaining;
  }

  getWindowResetInMs(): number {
    const now = Date.now();
    return Math.max(
      0,
      this.retryBudget.windowMs - (now - this.retryBudget.windowStart),
    );
  }
}

/**
 * Check if deadline has been exceeded
 */
export function checkDeadline(deadline: number | undefined, logger: StructuredLogger): void {
  if (deadline && Date.now() > deadline) {
    logger.warn("deadline_exceeded", {
      deadline: new Date(deadline).toISOString(),
    });
    throw new TranslationError(
      TranslationErrorCode.DEADLINE_EXCEEDED,
      "Translation deadline exceeded",
      undefined,
      false,
    );
  }
}
