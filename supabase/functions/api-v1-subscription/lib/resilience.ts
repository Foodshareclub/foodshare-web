/**
 * Retry with exponential backoff + jitter. Extracted verbatim from
 * webhook.ts (t_a614e5d2 split); used by the atomic processing path.
 */

import { logger } from "../../_shared/logger.ts";
import { RETRY_CONFIG } from "./config.ts";

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retryWithBackoff<T>(
  operation: () => Promise<T>,
  operationName: string,
): Promise<T> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= RETRY_CONFIG.maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (attempt === RETRY_CONFIG.maxRetries) {
        break;
      }

      const baseDelay = RETRY_CONFIG.baseDelayMs *
        Math.pow(RETRY_CONFIG.backoffMultiplier, attempt);
      const jitter = Math.random() * baseDelay * 0.1;
      const delay = Math.min(baseDelay + jitter, RETRY_CONFIG.maxDelayMs);

      logger.warn(`Retrying ${operationName}`, {
        attempt: attempt + 1,
        maxRetries: RETRY_CONFIG.maxRetries,
        delayMs: Math.round(delay),
        error: lastError.message,
      });

      await sleep(delay);
    }
  }

  throw lastError;
}
