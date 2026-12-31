/**
 * Orchestration: the LLMTranslationService class wiring cache, circuit
 * breakers, retry budget, quota tracking and provider adapters together
 * (extracted from llm-translation.ts; public surface unchanged).
 */

import { logger as sharedLogger } from "../../../_shared/logger.ts";

import { getSecretSync } from "../../../_shared/vault.ts";

import { LRUCache } from "./lru-cache.ts";

import { ALERT_THRESHOLDS, SUPPORTED_LANGUAGES, TranslationErrorCode } from "./types.ts";

import type {
  BatchTranslationResult,
  HealthStatus,
  LLMConfig,
  SupportedLanguage,
  TranslationCacheEntry,
  TranslationMetrics,
  TranslationOptions,
  TranslationResult,
} from "./types.ts";

import { StructuredLogger } from "./structured-logger.ts";

import { CircuitBreakerPool } from "./circuit-breaker.ts";

import { checkDeadline, RetryBudgetTracker } from "./retry.ts";

import { QuotaTracker } from "./quota.ts";

import {
  categorizeError,
  tryAmazonTranslate,
  tryDeepL,
  tryGoogleTranslate,
  tryMicrosoftTranslator,
  tryPrimaryService,
} from "./providers.ts";

export class LLMTranslationService {
  private config: LLMConfig;

  private readonly VERSION = "2.0.0";

  private readonly startupTime = Date.now();

  // LRU Cache with TTL

  private cache: LRUCache<string, TranslationCacheEntry>;

  private readonly CACHE_TTL = 3600000; // 1 hour

  private readonly MAX_CACHE_SIZE = 10000;

  // Timeouts - fast fail for quick fallback

  private readonly DEFAULT_TIMEOUT = 10000; // 10 seconds

  private readonly MAX_RETRIES = 1; // Single attempt - fail fast

  // Per-service circuit breakers

  private readonly breakers = new CircuitBreakerPool();

  // Retry budget - prevent cascading failures

  private readonly retry = new RetryBudgetTracker();

  // Round-robin fallback rotation

  private fallbackIndex = 0;

  // Quota tracking (fail-safe enforcement)

  private readonly quota = new QuotaTracker();

  // Request coalescing - prevent duplicate in-flight requests

  private inFlightRequests: Map<string, Promise<TranslationResult>> = new Map();

  // Metrics tracking

  private metrics: TranslationMetrics = {
    translations_total: 0,

    translations_cached: 0,

    translations_failed: 0,

    fallback_used: {},

    latency_samples: [],

    quality_samples: [],
  };

  constructor(config: LLMConfig) {
    // Warn if API key is missing — translate calls will fail but the function can still serve

    // cached translations and other non-LLM routes without crashing on startup

    if (!config.apiKey) {
      sharedLogger.warn(
        "LLM_TRANSLATION_API_KEY not set - LLM translation will be unavailable",
      );
    }

    this.config = {
      ...config,

      timeout: config.timeout || this.DEFAULT_TIMEOUT,

      maxRetries: config.maxRetries || this.MAX_RETRIES,
    };

    this.cache = new LRUCache(this.MAX_CACHE_SIZE, this.CACHE_TTL);
  }

  /**
   * Get available fallback services with quota remaining, in round-robin order
   * Uses circuit breakers and exhausted cache for fast path
   */
  private async getAvailableFallbackServices(
    charCount: number,
    logger: StructuredLogger,
  ): Promise<string[]> {
    const allServices = ["deepl", "google", "microsoft", "amazon"];
    const available: string[] = [];

    for (const service of allServices) {
      // Fast path 1: Skip if circuit breaker is open
      if (!this.breakers.isCircuitAllowed(service, logger)) {
        logger.debug("service_skipped_circuit", { service });
        continue;
      }

      // Fast path 2: Skip if known to be exhausted
      if (this.quota.isServiceExhausted(service, logger)) {
        logger.debug("service_skipped_exhausted", { service });
        continue;
      }

      // Slow path: Check quota in database
      if (await this.quota.hasQuotaRemaining(service, charCount, logger)) {
        available.push(service);
      } else {
        this.quota.markServiceExhausted(service, logger);
      }
    }

    if (available.length === 0) {
      logger.error("all_quotas_exhausted", { month: this.quota.getCurrentMonth() });
      return [];
    }

    // Rotate order for load balancing
    const startIndex = this.fallbackIndex % available.length;
    const rotated = [
      ...available.slice(startIndex),
      ...available.slice(0, startIndex),
    ];
    this.fallbackIndex++;

    logger.debug("fallback_services_available", { services: rotated });
    return rotated;
  }

  /**
   * Try a specific fallback service
   */
  private async tryFallbackService(
    service: string,
    text: string,
    sourceLang: string,
    targetLang: string,
  ): Promise<TranslationResult> {
    switch (service) {
      case "deepl":
        return tryDeepL(this.config, this.cache, text, sourceLang, targetLang);
      case "google":
        return tryGoogleTranslate(this.config, this.cache, text, sourceLang, targetLang);
      case "microsoft":
        return tryMicrosoftTranslator(this.config, this.cache, text, sourceLang, targetLang);
      case "amazon":
        return tryAmazonTranslate(this.config, this.cache, text, sourceLang, targetLang);
      default:
        return { text, cached: false, quality: 0 } as any;
    }
  }

  /**
   * Comprehensive health check with detailed status
   */
  async checkHealth(): Promise<HealthStatus> {
    const logger = new StructuredLogger(undefined, "health-check");
    const alerts: string[] = [];
    let overallStatus: "HEALTHY" | "DEGRADED" | "UNHEALTHY" = "HEALTHY";

    // Get quota info for all services
    const quotaInfo = await this.quota.getQuotaInfo();

    // Build service status
    const services: HealthStatus["services"] = {};
    const serviceNames = ["llm", "deepl", "google", "microsoft", "amazon"];

    for (const service of serviceNames) {
      const cb = this.breakers.getCircuitBreaker(service);
      const quota = quotaInfo[service];

      let status: "UP" | "DOWN" | "DEGRADED" = "UP";

      // Check circuit breaker state
      if (cb.state === "OPEN") {
        status = "DOWN";
        overallStatus = "DEGRADED";
        alerts.push(`${service} circuit breaker is OPEN`);
      } else if (cb.state === "HALF_OPEN") {
        status = "DEGRADED";
        if (overallStatus === "HEALTHY") overallStatus = "DEGRADED";
      }

      // Check quota (skip for llm)
      let quotaRemaining = 0;
      let quotaPercent = 0;
      if (quota) {
        quotaRemaining = quota.remaining;
        quotaPercent = quota.percent;

        if (quota.percent >= ALERT_THRESHOLDS.quotaCritical) {
          status = "DOWN";
          overallStatus = "DEGRADED";
          alerts.push(
            `${service} quota critical: ${(quota.percent * 100).toFixed(1)}% used`,
          );
        } else if (quota.percent >= ALERT_THRESHOLDS.quotaWarning) {
          if (status === "UP") status = "DEGRADED";
          alerts.push(
            `${service} quota warning: ${(quota.percent * 100).toFixed(1)}% used`,
          );
        }
      }

      // Check if service is exhausted
      if (this.quota.exhaustedServices.has(service)) {
        status = "DOWN";
        if (overallStatus === "HEALTHY") overallStatus = "DEGRADED";
      }

      services[service] = {
        status,
        circuitBreaker: cb.state,
        quotaRemaining,
        quotaPercent,
        lastSuccess: this.breakers.serviceLastSuccess.get(service)
          ? new Date(this.breakers.serviceLastSuccess.get(service)!).toISOString()
          : undefined,
        lastError: this.breakers.serviceLastError.get(service),
      };
    }

    // Check if all fallback services are down
    const fallbackServices = ["deepl", "google", "microsoft", "amazon"];
    const allFallbacksDown = fallbackServices.every((s) => services[s].status === "DOWN");
    if (allFallbacksDown) {
      overallStatus = "UNHEALTHY";
      alerts.push("All fallback services are unavailable");
    }

    // Check error rate from metrics
    const errorRate = this.metrics.translations_total > 0
      ? this.metrics.translations_failed / this.metrics.translations_total
      : 0;
    if (errorRate >= ALERT_THRESHOLDS.errorRateCritical) {
      overallStatus = "UNHEALTHY";
      alerts.push(`Error rate critical: ${(errorRate * 100).toFixed(1)}%`);
    } else if (errorRate >= ALERT_THRESHOLDS.errorRateWarning) {
      if (overallStatus === "HEALTHY") overallStatus = "DEGRADED";
      alerts.push(`Error rate elevated: ${(errorRate * 100).toFixed(1)}%`);
    }

    // Get cache stats
    const cacheStats = this.cache.getStats();

    // Retry budget info
    const windowResetIn = this.retry.getWindowResetInMs();

    logger.info("health_check_complete", {
      status: overallStatus,
      alertCount: alerts.length,
    });

    return {
      status: overallStatus,
      timestamp: new Date().toISOString(),
      uptime_ms: Date.now() - this.startupTime,
      version: this.VERSION,
      services,
      cache: {
        size: cacheStats.size,
        maxSize: cacheStats.maxSize,
        hitRate: cacheStats.hitRate,
      },
      retryBudget: {
        remaining: this.retry.getRemaining(),
        windowResetIn,
      },
      alerts,
    };
  }

  /**
   * Get current metrics snapshot
   */
  getMetrics(): TranslationMetrics & {
    cache: { hitRate: number; size: number };
  } {
    const cacheStats = this.cache.getStats();
    return {
      ...this.metrics,
      cache: {
        hitRate: cacheStats.hitRate,
        size: cacheStats.size,
      },
    };
  }

  /**
   * Validate if a language is supported
   */
  static isValidLanguage(lang: string): lang is SupportedLanguage {
    return SUPPORTED_LANGUAGES.includes(lang as SupportedLanguage);
  }

  /**
   * Get list of supported languages
   */
  static getSupportedLanguages(): readonly string[] {
    return SUPPORTED_LANGUAGES;
  }

  /**
   * Translate text with enterprise-grade reliability patterns
   * - Request coalescing for duplicate requests
   * - Circuit breakers per service
   * - Retry budget to prevent cascading failures
   * - Deadline support for timeout guarantees
   */
  async translate(
    text: string,
    sourceLang: string,
    targetLang: string,
    context?: string,
    options?: TranslationOptions,
  ): Promise<TranslationResult> {
    const startTime = Date.now();
    const logger = new StructuredLogger(options?.requestId);
    const requestId = logger.getRequestId();
    const cacheKey = `${sourceLang}:${targetLang}:${text}`;

    // Calculate deadline
    const deadline = options?.deadline ||
      (options?.timeout ? Date.now() + options.timeout : undefined);

    logger.info("translate_start", {
      sourceLang,
      targetLang,
      textLength: text.length,
      hasDeadline: !!deadline,
    });

    // Request coalescing - check for in-flight request
    const inFlight = this.inFlightRequests.get(cacheKey);
    if (inFlight) {
      logger.debug("request_coalesced", {
        cacheKey: cacheKey.substring(0, 50),
      });
      return inFlight;
    }

    // Create and track new request
    const promise = this.translateInternal(
      text,
      sourceLang,
      targetLang,
      context,
      deadline,
      logger,
    );
    this.inFlightRequests.set(cacheKey, promise);

    try {
      const result = await promise;
      const latency = Date.now() - startTime;

      // Update metrics
      this.metrics.translations_total++;
      this.metrics.latency_samples.push(latency);
      if (this.metrics.latency_samples.length > 1000) {
        this.metrics.latency_samples = this.metrics.latency_samples.slice(-500);
      }
      if (result.cached) this.metrics.translations_cached++;
      if (!result.success) this.metrics.translations_failed++;
      if (result.service !== "llm" && result.success) {
        this.metrics.fallback_used[result.service] =
          (this.metrics.fallback_used[result.service] || 0) + 1;
      }
      this.metrics.quality_samples.push(result.quality);
      if (this.metrics.quality_samples.length > 1000) {
        this.metrics.quality_samples = this.metrics.quality_samples.slice(-500);
      }

      // Check latency thresholds
      if (latency > ALERT_THRESHOLDS.latencyCriticalMs) {
        logger.error("latency_critical", { latency_ms: latency });
      } else if (latency > ALERT_THRESHOLDS.latencyWarningMs) {
        logger.warn("latency_warning", { latency_ms: latency });
      }

      logger.info("translate_complete", {
        success: result.success,
        service: result.service,
        cached: result.cached,
        quality: result.quality.toFixed(2),
        latency_ms: latency,
      });

      return { ...result, latency_ms: latency, requestId };
    } finally {
      this.inFlightRequests.delete(cacheKey);
    }
  }

  /**
   * Internal translation logic with all reliability patterns
   */
  private async translateInternal(
    text: string,
    sourceLang: string,
    targetLang: string,
    context: string | undefined,
    deadline: number | undefined,
    logger: StructuredLogger,
  ): Promise<TranslationResult> {
    const requestId = logger.getRequestId();
    const cacheKey = `${sourceLang}:${targetLang}:${text}`;

    // Check deadline
    checkDeadline(deadline, logger);

    // Check LRU cache first
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return {
        success: true,
        text: cached.text,
        cached: true,
        cacheLayer: "memory",
        quality: cached.quality,
        service: cached.service,
        latency_ms: 0,
        requestId,
      };
    }

    let shouldTryFallback = false;
    // let _usedService = "llm";

    // Check circuit breaker for primary service
    if (!this.breakers.isCircuitAllowed("llm", logger)) {
      logger.info("primary_circuit_open", { action: "trying_fallback" });
      shouldTryFallback = true;
    }

    // Try primary service if circuit allows
    if (!shouldTryFallback) {
      let lastError: Error | null = null;

      for (let attempt = 0; attempt < this.config.maxRetries!; attempt++) {
        // Check deadline and retry budget
        checkDeadline(deadline, logger);
        if (attempt > 0 && !this.retry.canRetry(logger)) {
          logger.warn("retry_budget_exhausted", { attempt });
          break;
        }

        try {
          const result = await tryPrimaryService(
            this.config,
            text,
            sourceLang,
            targetLang,
            context,
          );

          if (result.quality > 0.5) {
            // Cache the result
            this.cache.set(cacheKey, {
              text: result.text,
              quality: result.quality,
              service: "llm",
            });

            this.breakers.recordCircuitSuccess("llm", logger);
            logger.info("primary_success", {
              attempt: attempt + 1,
              quality: result.quality.toFixed(2),
            });

            return {
              success: true,
              text: result.text,
              cached: false,
              cacheLayer: "llm",
              quality: result.quality,
              service: "llm",
              latency_ms: 0,
              requestId,
              tokensUsed: result.tokensUsed,
              retries: attempt,
            };
          }

          // Low quality - try fallback
          logger.warn("primary_low_quality", {
            quality: result.quality.toFixed(2),
          });
          shouldTryFallback = true;
          break;
        } catch (error) {
          lastError = error as Error;
          const errorType = categorizeError(lastError);

          if (attempt > 0) this.retry.consumeRetry();

          logger.warn("primary_attempt_failed", {
            attempt: attempt + 1,
            errorType,
            error: lastError.message,
          });

          // Exponential backoff (but check deadline first)
          if (attempt < this.config.maxRetries! - 1) {
            const backoffMs = Math.pow(2, attempt) * 1000;
            if (deadline && Date.now() + backoffMs > deadline) {
              logger.warn("skipping_backoff_deadline", { backoffMs });
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, backoffMs));
          }
        }
      }

      if (lastError) {
        this.breakers.recordCircuitFailure("llm", lastError.message, logger);
        shouldTryFallback = true;
      }
    }

    // Try fallback services
    if (shouldTryFallback) {
      const charCount = text.length;
      const availableServices = await this.getAvailableFallbackServices(
        charCount,
        logger,
      );

      if (availableServices.length === 0) {
        return {
          success: false,
          text,
          cached: false,
          cacheLayer: "fallback",
          quality: 0,
          service: "none",
          latency_ms: 0,
          requestId,
          error: {
            code: TranslationErrorCode.QUOTA_EXHAUSTED,
            message: "All translation service quotas exhausted",
            retryable: false,
          },
        };
      }

      for (const service of availableServices) {
        // Check deadline before each fallback attempt
        checkDeadline(deadline, logger);

        // Check circuit breaker
        if (!this.breakers.isCircuitAllowed(service, logger)) {
          continue;
        }

        const result = await this.tryFallbackService(
          service,
          text,
          sourceLang,
          targetLang,
        );

        if (result.quality > 0.5) {
          // Record usage and circuit success
          await this.quota.recordUsage(service, charCount, logger);
          this.breakers.recordCircuitSuccess(service, logger);

          // Cache the result
          this.cache.set(cacheKey, {
            text: result.text,
            quality: result.quality,
            service,
          });

          logger.info("fallback_success", {
            service,
            quality: result.quality.toFixed(2),
          });
          // _usedService = service;

          return {
            success: true,
            text: result.text,
            cached: false,
            cacheLayer: "fallback",
            quality: result.quality,
            service,
            latency_ms: 0,
            requestId,
          };
        }

        this.breakers.recordCircuitFailure(service, "Low quality translation", logger);
        logger.warn("fallback_low_quality", {
          service,
          quality: result.quality.toFixed(2),
        });
      }
    }

    // All services failed
    logger.error("all_services_failed", { textLength: text.length });

    return {
      success: false,
      text,
      cached: false,
      cacheLayer: "fallback",
      quality: 0,
      service: "none",
      latency_ms: 0,
      requestId,
      retries: this.config.maxRetries,
      error: {
        code: TranslationErrorCode.ALL_SERVICES_FAILED,
        message: "All translation services failed",
        retryable: true,
      },
    };
  }

  /**
   * Batch translate multiple texts in parallel with concurrency control
   */
  async batchTranslate(
    texts: string[],
    sourceLang: string,
    targetLang: string,
    context?: string,
    options?: TranslationOptions,
  ): Promise<BatchTranslationResult> {
    const startTime = Date.now();
    const logger = new StructuredLogger(options?.requestId);
    const requestId = logger.getRequestId();

    logger.info("batch_translate_start", {
      count: texts.length,
      sourceLang,
      targetLang,
    });

    let fromCache = 0;
    let fromLLM = 0;

    // Translate all texts in parallel with concurrency limit
    const CONCURRENCY_LIMIT = 5;
    const results: TranslationResult[] = [];

    for (let i = 0; i < texts.length; i += CONCURRENCY_LIMIT) {
      const batch = texts.slice(i, i + CONCURRENCY_LIMIT);
      const batchResults = await Promise.all(
        batch.map((text) =>
          this.translate(text, sourceLang, targetLang, context, {
            ...options,
            requestId: `${requestId}-${i}`,
          })
        ),
      );
      results.push(...batchResults);
    }

    // Extract translations and quality scores
    const translations = results.map((r) => r.text);
    const quality = results.map((r) => r.quality);

    // Count cache hits
    fromCache = results.filter((r) => r.cached).length;
    fromLLM = results.filter((r) => !r.cached && r.success).length;

    const totalTime = Date.now() - startTime;

    logger.info("batch_translate_complete", {
      count: texts.length,
      fromCache,
      fromLLM,
      failed: results.filter((r) => !r.success).length,
      totalTime_ms: totalTime,
    });

    return {
      translations,
      quality,
      totalTime,
      fromCache,
      fromLLM,
      requestId,
    };
  }

  /**
   * Translate with smart chunking for long texts
   */
  async translateLongText(
    text: string,
    sourceLang: string,
    targetLang: string,
    context?: string,
    maxChunkSize: number = 500,
    options?: TranslationOptions,
  ): Promise<TranslationResult> {
    const logger = new StructuredLogger(options?.requestId);

    // If text is short enough, translate directly
    if (text.length <= maxChunkSize) {
      return this.translate(text, sourceLang, targetLang, context, options);
    }

    logger.info("long_text_chunking", {
      textLength: text.length,
      maxChunkSize,
    });

    // Split into sentences
    const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
    const chunks: string[] = [];
    let currentChunk = "";

    for (const sentence of sentences) {
      if ((currentChunk + sentence).length <= maxChunkSize) {
        currentChunk += sentence;
      } else {
        if (currentChunk) chunks.push(currentChunk.trim());
        currentChunk = sentence;
      }
    }
    if (currentChunk) chunks.push(currentChunk.trim());

    logger.debug("chunks_created", { chunkCount: chunks.length });

    // Translate chunks in parallel
    const batchResult = await this.batchTranslate(
      chunks,
      sourceLang,
      targetLang,
      context,
      options,
    );

    // Combine translated chunks
    const combinedText = batchResult.translations.join(" ");
    const avgQuality = batchResult.quality.reduce((a, b) => a + b, 0) /
      batchResult.quality.length;

    return {
      success: true,
      text: combinedText,
      cached: false,
      cacheLayer: "llm",
      quality: avgQuality,
      service: "batch",
      latency_ms: batchResult.totalTime,
      requestId: batchResult.requestId,
    };
  }

  /**
   * Clear memory cache
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Get cache stats (deprecated - use getMetrics instead)
   */
  getCacheStats(): { size: number; maxSize: number; hitRate: number } {
    return this.cache.getStats();
  }

  /**
   * Warm up cache with common translations
   */
  async warmupCache(
    commonPhrases: string[],
    targetLangs: string[],
    sourceLang: string = "en",
  ): Promise<void> {
    const logger = new StructuredLogger();
    logger.info("cache_warmup_start", {
      phrases: commonPhrases.length,
      languages: targetLangs.length,
    });

    for (const lang of targetLangs) {
      await this.batchTranslate(
        commonPhrases,
        sourceLang,
        lang,
        "food-sharing",
      );
    }

    const stats = this.cache.getStats();
    logger.info("cache_warmup_complete", { cacheSize: stats.size });
  }
}

// ============================================================================
// SINGLETON EXPORT
// ============================================================================

/**
 * Create the translation service singleton with environment configuration
 * All sensitive values MUST come from environment variables - no fallbacks
 */
function createTranslationService(): LLMTranslationService {
  const apiKey = Deno.env.get("LLM_TRANSLATION_API_KEY");
  if (!apiKey) {
    sharedLogger.error(
      "CRITICAL: LLM_TRANSLATION_API_KEY environment variable is required",
    );
    // Don't throw here - let the constructor handle validation
  }

  const rawEndpoint = (
    Deno.env.get("LLM_TRANSLATION_ENDPOINT") ||
    "https://translate.foodshare.club/api/translate"
  ).replace(/\/+$/, "");
  const endpoint = rawEndpoint.endsWith("/api/translate")
    ? rawEndpoint
    : `${rawEndpoint}/api/translate`;

  return new LLMTranslationService({
    endpoint,
    apiKey: apiKey || "", // Will fail in constructor if empty
    cfAccessClientId: Deno.env.get("CF_ACCESS_CLIENT_ID") || "",
    cfAccessClientSecret: Deno.env.get("CF_ACCESS_CLIENT_SECRET") || "",
    timeout: 10000, // 10 seconds - fast fail for quick fallback
    maxRetries: 1, // Single attempt - rely on fallbacks
    deeplApiKey: Deno.env.get("DEEPL_API_KEY"),
    googleApiKey: Deno.env.get("GOOGLE_TRANSLATE_API_KEY"),
    microsoftApiKey: Deno.env.get("MICROSOFT_TRANSLATOR_API_KEY"),
    microsoftRegion: Deno.env.get("MICROSOFT_TRANSLATOR_REGION"),
    awsAccessKeyId: getSecretSync("AWS_ACCESS_KEY_ID"),
    awsSecretAccessKey: getSecretSync("AWS_SECRET_ACCESS_KEY"),
    awsRegion: getSecretSync("AWS_REGION"),
  });
}

export const llmTranslationService = createTranslationService();
