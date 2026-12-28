/**
 * Brute-force protection and resend rate limiting for the auth handlers.
 *
 * Extracted from handlers/auth.ts (t_e5fe7e03); behavior-preserving.
 * resendRateLimitMap is module-private here, same as in the monolith.
 */

import { logger } from "../../../_shared/logger.ts";
import { updateProfile } from "../../services/profile.ts";

// Brute-force protection constants
export const MAX_VERIFICATION_ATTEMPTS = 5;
const LOCKOUT_DURATION_MINUTES = 15;

// Rate limiting for resend code (3 requests per hour per user)
const RESEND_RATE_LIMIT_MAX = 3;
const RESEND_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const resendRateLimitMap = new Map<
  number,
  { count: number; resetAt: number }
>();

/**
 * Check if user can resend verification code
 */
export function checkResendRateLimit(
  userId: number,
): { allowed: boolean; remainingMinutes?: number } {
  const now = Date.now();
  const limit = resendRateLimitMap.get(userId);

  // Clean up expired entry
  if (limit && limit.resetAt < now) {
    resendRateLimitMap.delete(userId);
  }

  const current = resendRateLimitMap.get(userId);

  if (!current) {
    // First request in window
    resendRateLimitMap.set(userId, {
      count: 1,
      resetAt: now + RESEND_RATE_LIMIT_WINDOW_MS,
    });
    return { allowed: true };
  }

  if (current.count >= RESEND_RATE_LIMIT_MAX) {
    const remainingMs = current.resetAt - now;
    const remainingMinutes = Math.ceil(remainingMs / 60000);
    return { allowed: false, remainingMinutes };
  }

  // Increment count
  current.count++;
  resendRateLimitMap.set(userId, current);
  return { allowed: true };
}

/**
 * Check if account is locked due to too many failed attempts
 */
export function isAccountLocked(profile: {
  verification_attempts?: number | null;
  verification_locked_until?: string | null;
}): { locked: boolean; remainingMinutes?: number } {
  if (!profile.verification_locked_until) {
    return { locked: false };
  }

  const lockedUntil = new Date(profile.verification_locked_until);
  const now = new Date();

  if (lockedUntil > now) {
    const remainingMs = lockedUntil.getTime() - now.getTime();
    const remainingMinutes = Math.ceil(remainingMs / 60000);
    return { locked: true, remainingMinutes };
  }

  return { locked: false };
}

/**
 * Increment failed verification attempts and lock if threshold exceeded
 */
export async function incrementFailedAttempts(
  profileId: string,
  currentAttempts: number = 0,
): Promise<void> {
  const newAttempts = currentAttempts + 1;

  if (newAttempts >= MAX_VERIFICATION_ATTEMPTS) {
    // Lock the account
    const lockedUntil = new Date(
      Date.now() + LOCKOUT_DURATION_MINUTES * 60 * 1000,
    );
    await updateProfile(profileId, {
      verification_attempts: newAttempts,
      verification_locked_until: lockedUntil.toISOString(),
    });
    logger.warn("Account locked due to too many failed verification attempts", {
      profileId,
      attempts: newAttempts,
      lockedUntil: lockedUntil.toISOString(),
    });
  } else {
    await updateProfile(profileId, {
      verification_attempts: newAttempts,
    });
  }
}
