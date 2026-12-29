/**
 * Enterprise Dynamic Content Translation Handler
 *
 * Translates user-generated content (forum posts, challenges, listings)
 * using self-hosted LLM at translate.foodshare.club
 *
 * Features:
 * - 3-layer caching: Memory → Database → LLM
 * - Content-hash deduplication
 * - Stale-while-revalidate
 * - Quality tracking
 * - Analytics
 * - Batch support
 */

import { getSupabaseClient } from "../../_shared/supabase.ts";
import { logAiUsage } from "../../_shared/ai-budget.ts";
import { logger } from "../../_shared/logger.ts";
import { markCacheHit } from "../../_shared/context.ts";
import { llmTranslationService } from "../services/llm-translation.ts";

// In-memory cache (L1)
const memoryCache = new Map<string, {
  text: string;
  quality: number;
  timestamp: number;
}>();
const MEMORY_TTL = 3600000; // 1 hour
const MAX_MEMORY_SIZE = 10000;

// Supported locales (21 languages)
const SUPPORTED_LOCALES = [
  "cs",
  "de",
  "es",
  "fr",
  "pt",
  "ru",
  "uk",
  "zh",
  "hi",
  "ar",
  "it",
  "pl",
  "nl",
  "ja",
  "ko",
  "tr",
  "sv",
  "vi",
  "id",
  "th",
];

interface TranslateRequest {
  text?: string;
  targetLocale?: string;
  /** Legacy field sent by older mobile builds to /api-v1-localization/translate. */
  targetLanguage?: string;
  sourceLanguage?: string;
  contentType?: string;
  batch?: { texts: string[] };
}

export default async function translateContentHandler(
  req: Request,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const startTime = performance.now();

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Method not allowed",
      }),
      {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }

  try {
    const body: TranslateRequest = await req.json();
    const { text = "", contentType = "general", batch } = body;
    const requestedLocale = (body.targetLocale ?? body.targetLanguage ?? "")
      .trim();
    const targetLocale = SUPPORTED_LOCALES.includes(requestedLocale)
      ? requestedLocale
      : requestedLocale.toLowerCase().split(/[-_]/)[0];
    const sourceLanguage = body.sourceLanguage || "en";

    // English is the source language, so there is nothing to translate.
    // Accept it instead of rejecting the legacy /translate request.
    if (targetLocale === "en") {
      if (batch?.texts && batch.texts.length > 0) {
        return new Response(
          JSON.stringify({
            success: true,
            translations: batch.texts,
            sourceLanguage,
            targetLanguage: targetLocale,
            cached: true,
            cacheLayer: "source",
            quality: 1,
            responseTimeMs: Math.round(performance.now() - startTime),
          }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
      if (!text || text.trim().length === 0) {
        return new Response(
          JSON.stringify({ success: false, error: "Text is required" }),
          {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          translatedText: text,
          sourceLanguage,
          targetLanguage: targetLocale,
          cached: true,
          cacheLayer: "source",
          quality: 1,
          responseTimeMs: Math.round(performance.now() - startTime),
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Validate locale
    if (!SUPPORTED_LOCALES.includes(targetLocale)) {
      return new Response(
        JSON.stringify({
          success: false,
          error: `Unsupported locale: ${requestedLocale}`,
          supportedLocales: SUPPORTED_LOCALES,
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Handle batch translation
    if (batch?.texts && batch.texts.length > 0) {
      const translations = await translateBatch(
        batch.texts,
        targetLocale,
        contentType,
        sourceLanguage,
      );
      return new Response(
        JSON.stringify({
          success: true,
          translations,
          sourceLanguage,
          targetLanguage: targetLocale,
          cached: false,
          quality: 0.95,
          responseTimeMs: Math.round(performance.now() - startTime),
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Validate single text
    if (!text || text.trim().length === 0) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Text is required",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // L1: Check memory cache
    const cacheKey = `${targetLocale}:${hashText(text)}`;
    const memoryCached = memoryCache.get(cacheKey);
    if (memoryCached && Date.now() - memoryCached.timestamp < MEMORY_TTL) {
      logger.debug("Translation cache hit (memory)", { locale: targetLocale });
      markCacheHit();
      return new Response(
        JSON.stringify({
          success: true,
          translatedText: memoryCached.text,
          sourceLanguage,
          targetLanguage: targetLocale,
          cached: true,
          cacheLayer: "memory",
          quality: memoryCached.quality,
          responseTimeMs: Math.round(performance.now() - startTime),
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // L2: Check database cache
    const supabase = getSupabaseClient();

    const { data: dbResult, error: dbError } = await supabase.rpc(
      "get_or_translate",
      {
        p_source_text: text,
        p_target_locale: targetLocale,
        p_content_type: contentType,
      },
    );

    if (dbError) {
      logger.warn("Database cache lookup error", {
        error: dbError.message,
        code: dbError.code,
        details: dbError.details,
        hint: dbError.hint,
      });
      // Continue to LLM if database fails
    }

    if (dbResult?.[0]?.cache_hit) {
      const row = dbResult[0] as {
        translated_text: string;
        quality_score?: number;
      };
      const translatedText = row.translated_text;
      const quality = row.quality_score || 0.95;

      // Promote to memory cache
      updateMemoryCache(cacheKey, translatedText, quality);

      logger.debug("Translation cache hit (database)", {
        locale: targetLocale,
      });
      markCacheHit();
      return new Response(
        JSON.stringify({
          success: true,
          translatedText,
          sourceLanguage,
          targetLanguage: targetLocale,
          cached: true,
          cacheLayer: "database",
          quality,
          responseTimeMs: Math.round(performance.now() - startTime),
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // L3: Call LLM (with fallback chain: LLM → DeepL → Google → Microsoft → Amazon)
    logger.debug("Translation cache miss, calling LLM", {
      locale: targetLocale,
      contentType,
    });
    const llmResult = await llmTranslationService.translate(
      text,
      sourceLanguage,
      targetLocale,
      contentType,
    );

    // Determine cache layer from service used
    const cacheLayer = llmResult.service === "llm"
      ? "llm"
      : llmResult.service === "none"
      ? "failed"
      : llmResult.service || "llm";

    // Only cache high-quality translations (quality > 0.5)
    // This prevents cache poisoning from failed/low-quality translations
    if (llmResult.quality > 0.5) {
      // Store in database cache (fire and forget)
      (async () => {
        try {
          await supabase.rpc("store_translation", {
            p_source_text: text,
            p_translated_text: llmResult.text,
            p_target_locale: targetLocale,
            p_content_type: contentType,
            p_quality_score: llmResult.quality,
          });
          logger.debug("Translation stored in database cache", {
            service: llmResult.service,
          });
        } catch (err) {
          logger.warn("Failed to store translation", err as any);
        }
      })();

      // Store in memory cache
      updateMemoryCache(cacheKey, llmResult.text, llmResult.quality);
    } else {
      logger.warn("Translation quality too low, not caching", {
        quality: llmResult.quality.toFixed(2),
        service: llmResult.service,
      });
    }

    // Track analytics (fire and forget)
    (async () => {
      try {
        await supabase.from("translation_usage_analytics").insert({
          target_locale: targetLocale,
          content_type: contentType,
          cache_hit: false,
          response_time_ms: Math.round(performance.now() - startTime),
          tokens_used: llmResult.tokensUsed,
        });
      } catch (err) {
        logger.warn("Failed to track analytics", {
          error: (err as any).message,
        });
      }
      // AI budget metering (design doc t_06350342 §3.2-8): translate is
      // self-hosted — ledger-only, no cap enforcement.
      await logAiUsage({
        feature: "translate",
        amount: llmResult.tokensUsed ?? 1,
        provider: "self-hosted",
        client: supabase,
      });
    })();

    // Return actual success status from LLM service
    const success = llmResult.success !== false && llmResult.quality > 0;

    return new Response(
      JSON.stringify({
        success,
        translatedText: llmResult.text,
        sourceLanguage,
        targetLanguage: targetLocale,
        cached: false,
        cacheLayer,
        quality: llmResult.quality,
        service: llmResult.service,
        responseTimeMs: Math.round(performance.now() - startTime),
        ...(llmResult.error &&
          { error: llmResult.error.message || "Translation failed" }),
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    logger.error("Translation error", { error: (error as Error).message });
    return new Response(
      JSON.stringify({
        success: false,
        error: (error as Error).message,
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }
}

/**
 * Simple hash function for cache keys
 */
function hashText(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(36);
}

/**
 * Update memory cache with LRU eviction
 */
function updateMemoryCache(key: string, text: string, quality: number): void {
  if (memoryCache.size >= MAX_MEMORY_SIZE) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  memoryCache.set(key, { text, quality, timestamp: Date.now() });
}

/**
 * Batch translate multiple texts
 */
async function translateBatch(
  texts: string[],
  targetLocale: string,
  contentType: string,
  sourceLanguage: string,
): Promise<string[]> {
  return llmTranslationService.batchTranslate(
    texts,
    sourceLanguage,
    targetLocale,
    contentType,
  ) as any;
}
