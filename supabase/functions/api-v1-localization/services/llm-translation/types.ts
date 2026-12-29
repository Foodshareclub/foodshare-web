/**
 * Shared types, error classes and constants for the LLM translation
 * service (extracted from llm-translation.ts).
 */

/** Supported languages (28 total) */
export const SUPPORTED_LANGUAGES = [
  "en",
  "ru",
  "es",
  "fr",
  "de",
  "it",
  "pt",
  "ja",
  "ko",
  "zh",
  "ar",
  "nl",
  "pl",
  "tr",
  "uk",
  "cs",
  "da",
  "fi",
  "el",
  "hu",
  "id",
  "no",
  "ro",
  "sk",
  "sv",
  "th",
  "vi",
  "hi",
] as const;

export type SupportedLanguage = typeof SUPPORTED_LANGUAGES[number];

/** Translation error codes for structured error handling */
export enum TranslationErrorCode {
  TIMEOUT = "TIMEOUT",
  RATE_LIMITED = "RATE_LIMITED",
  SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE",
  QUOTA_EXHAUSTED = "QUOTA_EXHAUSTED",
  INVALID_INPUT = "INVALID_INPUT",
  LOW_QUALITY = "LOW_QUALITY",
  ALL_SERVICES_FAILED = "ALL_SERVICES_FAILED",
  DEADLINE_EXCEEDED = "DEADLINE_EXCEEDED",
  CIRCUIT_OPEN = "CIRCUIT_OPEN",
}

/** Structured translation error */
export class TranslationError extends Error {
  constructor(
    public code: TranslationErrorCode,
    message: string,
    public service?: string,
    public retryable: boolean = false,
    public retryAfter?: number,
  ) {
    super(message);
    this.name = "TranslationError";
  }
}

/** Circuit breaker state per service */
export interface CircuitBreakerState {
  failures: number;
  successes: number;
  lastFailure: number;
  lastSuccess: number;
  state: "CLOSED" | "OPEN" | "HALF_OPEN";
  openUntil: number;
}

/** Retry budget to limit cascading retries */
export interface RetryBudget {
  remaining: number;
  windowStart: number;
  windowMs: number;
  maxRetries: number;
}

/** Translation options */
export interface TranslationOptions {
  deadline?: number;
  timeout?: number;
  priority?: "LOW" | "NORMAL" | "HIGH";
  requestId?: string;
}

/** Alert thresholds for monitoring */
export const ALERT_THRESHOLDS = {
  quotaWarning: 0.8,
  quotaCritical: 0.95,
  errorRateWarning: 0.05,
  errorRateCritical: 0.15,
  latencyWarningMs: 5000,
  latencyCriticalMs: 15000,
};

export interface LLMConfig {
  endpoint: string;
  apiKey: string;
  cfAccessClientId: string;
  cfAccessClientSecret: string;
  timeout?: number;
  maxRetries?: number;
  deeplApiKey?: string;
  googleApiKey?: string;
  microsoftApiKey?: string;
  microsoftRegion?: string;
  awsAccessKeyId?: string;
  awsSecretAccessKey?: string;
  awsRegion?: string;
}

/** Enhanced translation result with enterprise metadata */
export interface TranslationResult {
  success: boolean;
  text: string;
  cached: boolean;
  cacheLayer: "memory" | "llm" | "fallback";
  quality: number;
  service: string;
  latency_ms: number;
  requestId: string;
  tokensUsed?: number;
  retries?: number;
  error?: {
    code: TranslationErrorCode;
    message: string;
    retryable: boolean;
  };
}

export interface BatchTranslationResult {
  translations: string[];
  quality: number[];
  totalTime: number;
  fromCache: number;
  fromLLM: number;
  requestId: string;
}

/** Comprehensive health status */
export interface HealthStatus {
  status: "HEALTHY" | "DEGRADED" | "UNHEALTHY";
  timestamp: string;
  uptime_ms: number;
  version: string;
  services: {
    [key: string]: {
      status: "UP" | "DOWN" | "DEGRADED";
      circuitBreaker: "CLOSED" | "OPEN" | "HALF_OPEN";
      quotaRemaining: number;
      quotaPercent: number;
      lastSuccess?: string;
      lastError?: string;
    };
  };
  cache: {
    size: number;
    maxSize: number;
    hitRate: number;
  };
  retryBudget: {
    remaining: number;
    windowResetIn: number;
  };
  alerts: string[];
}

/** Translation metrics for monitoring */
export interface TranslationMetrics {
  translations_total: number;
  translations_cached: number;
  translations_failed: number;
  fallback_used: Record<string, number>;
  latency_samples: number[];
  quality_samples: number[];
}

/** Cache entry shape stored by the translation service (was an inline type). */
export interface TranslationCacheEntry {
  text: string;
  quality: number;
  service: string;
}
