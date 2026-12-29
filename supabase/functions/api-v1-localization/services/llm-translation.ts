/**
 * Enterprise-Grade LLM Translation Service
 *
 * Production-ready translation service with:
 * - 5-tier fallback: Self-hosted LLM → DeepL → Google → Microsoft → Amazon
 * - Per-service circuit breakers with half-open state
 * - Retry budget to prevent cascading failures
 * - Request deadlines for timeout guarantees
 * - Structured JSON logging with request correlation
 * - LRU cache with TTL and request coalescing
 * - Fail-safe quota enforcement
 * - Comprehensive health monitoring
 *
 * Thin facade: implementation lives in ./llm-translation/ (types, cache,
 * circuit breakers, retry, quota, provider adapters, orchestration).
 * Public surface unchanged.
 *
 * @version 2.0.0 - Enterprise Grade
 */

export { llmTranslationService } from "./llm-translation/service.ts";
export {
  ALERT_THRESHOLDS,
  SUPPORTED_LANGUAGES,
  TranslationError,
  TranslationErrorCode,
} from "./llm-translation/types.ts";
export type {
  BatchTranslationResult,
  HealthStatus,
  SupportedLanguage,
  TranslationMetrics,
  TranslationOptions,
  TranslationResult,
} from "./llm-translation/types.ts";
