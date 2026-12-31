/**
 * Quota tracking for translation providers: fail-safe exhausted-service
 * cache and monthly usage via Supabase RPCs (extracted from llm-translation.ts).
 */

import { getSupabaseClient } from "../../../_shared/supabase.ts";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logger as sharedLogger } from "../../../_shared/logger.ts";

import type { StructuredLogger } from "./structured-logger.ts";

import { ALERT_THRESHOLDS } from "./types.ts";

export class QuotaTracker {
  // Supabase client for quota tracking

  private supabase: SupabaseClient | null = null;

  // Free tier limits per service (characters per month)

  private readonly FREE_LIMITS: Record<string, number> = {
    deepl: 500000,

    google: 500000,

    microsoft: 2000000,

    amazon: 2000000,
  };

  // Exhausted services cache (fail-safe quota enforcement)

  readonly exhaustedServices: Map<string, number> = new Map();

  private readonly EXHAUSTED_CACHE_TTL = 300000; // 5 minutes

  /**
   * Get Supabase client for quota tracking (shared singleton)
   */
  private getSupabaseClientInstance() {
    if (!this.supabase) {
      this.supabase = getSupabaseClient();
    }
    return this.supabase;
  }

  /**
   * Get current month in YYYY-MM format
   */
  getCurrentMonth(): string {
    return new Date().toISOString().slice(0, 7);
  }

  /**
   * Check if service is known to be exhausted (fast path, no DB call)
   */
  isServiceExhausted(service: string, logger: StructuredLogger): boolean {
    const exhaustedAt = this.exhaustedServices.get(service);
    if (!exhaustedAt) return false;

    if (Date.now() - exhaustedAt > this.EXHAUSTED_CACHE_TTL) {
      this.exhaustedServices.delete(service);
      logger.debug("exhausted_cache_expired", { service });
      return false;
    }
    return true;
  }

  /**
   * Mark service as exhausted - will be skipped until cache expires
   */
  markServiceExhausted(service: string, logger: StructuredLogger): void {
    this.exhaustedServices.set(service, Date.now());
    logger.warn("service_exhausted", {
      service,
      skipDurationSec: this.EXHAUSTED_CACHE_TTL / 1000,
    });
  }

  /**
   * Check if a service has remaining quota for the current month
   * FAIL-OPEN: Returns true if quota cannot be verified (let the service try)
   * This prevents DB/network issues from blocking all translation services
   */
  async hasQuotaRemaining(
    service: string,
    charCount: number,
    logger: StructuredLogger,
  ): Promise<boolean> {
    try {
      const supabase = this.getSupabaseClientInstance();
      const monthYear = this.getCurrentMonth();

      const { data, error } = await supabase.rpc("get_translation_usage", {
        p_service: service,
        p_month: monthYear,
      });

      if (error) {
        // FAIL-OPEN: Allow service to be tried if we can't verify quota
        // The service API itself will reject if quota is actually exhausted
        logger.warn("quota_check_failed", {
          service,
          error: error.message,
          action: "allowing_service",
        });
        return true;
      }

      const remaining = data?.[0]?.remaining ?? this.FREE_LIMITS[service];
      const hasQuota = remaining >= charCount;

      if (!hasQuota) {
        logger.info("quota_exhausted", {
          service,
          remaining,
          needed: charCount,
        });
      }

      return hasQuota;
    } catch (err) {
      // FAIL-OPEN: Allow service to be tried on any error
      logger.warn("quota_check_error", {
        service,
        error: (err as Error).message,
        action: "allowing_service",
      });
      return true;
    }
  }

  /**
   * Get quota info for all services (for health check)
   */
  async getQuotaInfo(): Promise<
    Record<
      string,
      { used: number; limit: number; remaining: number; percent: number }
    >
  > {
    const quotaInfo: Record<
      string,
      { used: number; limit: number; remaining: number; percent: number }
    > = {};
    const monthYear = this.getCurrentMonth();

    try {
      const supabase = this.getSupabaseClientInstance();

      for (const [service, limit] of Object.entries(this.FREE_LIMITS)) {
        const { data } = await supabase.rpc("get_translation_usage", {
          p_service: service,
          p_month: monthYear,
        });

        const used = data?.[0]?.chars_used ?? 0;
        const remaining = limit - used;
        quotaInfo[service] = {
          used,
          limit,
          remaining,
          percent: used / limit,
        };
      }
    } catch (err) {
      // Return empty info on error — but say so: silently reporting
      // zeroed quotas looks like fresh budget when the database
      // answered nothing.
      sharedLogger.warn("Failed to load translation quota info", {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return quotaInfo;
  }

  /**
   * Record usage after successful translation
   * Also checks if quota was exceeded and marks service as exhausted
   */
  async recordUsage(service: string, charCount: number, logger: StructuredLogger): Promise<void> {
    try {
      const supabase = this.getSupabaseClientInstance();
      const monthYear = this.getCurrentMonth();

      const { data, error } = await supabase.rpc(
        "increment_translation_usage",
        {
          p_service: service,
          p_month: monthYear,
          p_chars: charCount,
          p_limit: this.FREE_LIMITS[service],
        },
      );

      if (error) {
        logger.warn("usage_record_failed", { service, error: error.message });
        return;
      }

      const newUsage = data?.[0]?.chars_used ?? 0;
      const freeLimit = this.FREE_LIMITS[service];
      const remaining = freeLimit - newUsage;
      const percentUsed = (newUsage / freeLimit * 100).toFixed(1);

      logger.info("usage_recorded", {
        service,
        chars: charCount,
        totalUsed: newUsage,
        limit: freeLimit,
        remaining,
        percentUsed: `${percentUsed}%`,
      });

      // Check alert thresholds
      if (newUsage / freeLimit >= ALERT_THRESHOLDS.quotaCritical) {
        logger.error("quota_critical", {
          service,
          percentUsed: `${percentUsed}%`,
        });
      } else if (newUsage / freeLimit >= ALERT_THRESHOLDS.quotaWarning) {
        logger.warn("quota_warning", {
          service,
          percentUsed: `${percentUsed}%`,
        });
      }

      // Immediately mark as exhausted if we exceeded the limit
      if (newUsage >= freeLimit) {
        this.markServiceExhausted(service, logger);
      }
    } catch (err) {
      logger.warn("usage_record_error", {
        service,
        error: (err as Error).message,
      });
    }
  }
}
