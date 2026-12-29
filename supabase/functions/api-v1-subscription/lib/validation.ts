/**
 * Required-field validation for parsed subscription events. Extracted
 * verbatim from webhook.ts (t_a614e5d2 split).
 */

import type { SubscriptionEvent } from "../../_shared/subscriptions/types.ts";

// =============================================================================
// Field Validation
// =============================================================================

interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateEventFields(event: SubscriptionEvent): ValidationResult {
  const errors: string[] = [];

  if (!event.eventId?.trim()) {
    errors.push("Missing eventId");
  }
  if (!event.subscription.originalTransactionId?.trim()) {
    errors.push("Missing originalTransactionId");
  }
  if (!event.subscription.productId?.trim()) {
    errors.push("Missing productId");
  }
  if (!event.subscription.status?.trim()) {
    errors.push("Missing subscription status");
  }

  const now = Date.now();
  const maxFutureMs = 7 * 24 * 60 * 60 * 1000;

  if (event.subscription.expiresDate) {
    const expiresTime = event.subscription.expiresDate.getTime();
    if (expiresTime > now + maxFutureMs * 52) {
      errors.push("expiresDate too far in future");
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
