/**
 * Provider adapters: the primary self-hosted LLM plus the DeepL, Google,
 * Microsoft and Amazon Translate fallbacks (extracted from llm-translation.ts).
 */

import { logger as sharedLogger } from "../../../_shared/logger.ts";

import { getSecret } from "../../../_shared/vault.ts";

import type { LRUCache } from "./lru-cache.ts";

import type { LLMConfig, TranslationCacheEntry, TranslationResult } from "./types.ts";

import { calculateQuality, getEnhancedContext } from "./quality.ts";

import {
  mapToAmazonLanguage,
  mapToDeepLLanguage,
  mapToGoogleLanguage,
  mapToMicrosoftLanguage,
} from "./languages.ts";

import { generateAwsSignature } from "./aws-signature.ts";

/**
 * Categorize error type for better logging
 */
export function categorizeError(error: Error): string {
  const msg = error.message.toLowerCase();
  if (msg.includes("timeout") || msg.includes("aborted")) return "TIMEOUT";
  if (msg.includes("429") || msg.includes("rate")) return "RATE_LIMITED";
  if (msg.includes("503") || msg.includes("502") || msg.includes("504")) {
    return "SERVICE_DOWN";
  }
  if (msg.includes("network") || msg.includes("fetch")) {
    return "NETWORK_ERROR";
  }
  return "UNKNOWN";
}

/**
 * Try the primary LLM translation service
 */
export async function tryPrimaryService(
  config: LLMConfig,
  text: string,
  sourceLang: string,
  targetLang: string,
  context?: string,
): Promise<TranslationResult> {
  const enhancedContext = getEnhancedContext(context || "post", text);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeout);

  try {
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": config.apiKey,
        "CF-Access-Client-Id": config.cfAccessClientId,
        "CF-Access-Client-Secret": config.cfAccessClientSecret,
      },
      body: JSON.stringify({
        text: text,
        targetLanguage: targetLang,
        sourceLanguage: sourceLang,
        context: enhancedContext,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Translation API error: ${response.status} - ${errorText}`,
      );
    }

    const data = await response.json();
    let translatedText = data.translatedText || data.text || text;

    // Clean up response
    if (typeof translatedText === "string") {
      const trimmed = translatedText.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("{\n")) {
        try {
          const cleanJson = trimmed.replace(/\n/g, "").replace(/\r/g, "");
          const parsed = JSON.parse(cleanJson);
          translatedText = parsed.translation || parsed.translatedText ||
            parsed.text ||
            translatedText;
        } catch {
          const patterns = [
            /"translation"\s*:\s*"([^"]+)"/,
            /"translatedText"\s*:\s*"([^"]+)"/,
            /"text"\s*:\s*"([^"]+)"/,
          ];
          for (const pattern of patterns) {
            const match = trimmed.match(pattern);
            if (match && match[1]) {
              translatedText = match[1];
              break;
            }
          }
        }
      }
      translatedText = translatedText
        .replace(/^(Translation:|Translated text:|Result:)\s*/i, "")
        .replace(/^["']|["']$/g, "")
        .trim();
    }

    const quality = calculateQuality(text, translatedText);
    return {
      text: translatedText,
      cached: false,
      quality,
      tokensUsed: data.tokensUsed,
    } as any;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Fallback translation using DeepL API
 */
export async function tryDeepL(
  config: LLMConfig,
  cache: LRUCache<string, TranslationCacheEntry>,
  text: string,
  sourceLang: string,
  targetLang: string,
): Promise<TranslationResult> {
  const deeplKey = config.deeplApiKey || Deno.env.get("DEEPL_API_KEY");

  if (!deeplKey) {
    sharedLogger.warn("DeepL API key not configured, skipping fallback");
    return { text, cached: false, quality: 0, service: "deepl" } as any;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout for DeepL

    const deeplTargetLang = mapToDeepLLanguage(targetLang);
    const deeplSourceLang = mapToDeepLLanguage(sourceLang);

    // Use free API endpoint (api-free.deepl.com) or pro (api.deepl.com)
    const endpoint = deeplKey.endsWith(":fx")
      ? "https://api-free.deepl.com/v2/translate"
      : "https://api.deepl.com/v2/translate";

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `DeepL-Auth-Key ${deeplKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: [text],
        source_lang: deeplSourceLang,
        target_lang: deeplTargetLang,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text();
      sharedLogger.error("DeepL API error", {
        status: response.status,
        error: errorText,
      });
      return { text, cached: false, quality: 0, service: "deepl" } as any;
    }

    const data = await response.json();
    const translatedText = data.translations?.[0]?.text;

    if (!translatedText || translatedText === text) {
      return { text, cached: false, quality: 0, service: "deepl" } as any;
    }

    // DeepL translations are high quality
    const quality = calculateQuality(text, translatedText);
    sharedLogger.info("DeepL fallback success", {
      quality: quality.toFixed(2),
    });

    // Cache the result
    if (quality > 0.5) {
      const cacheKey = `${sourceLang}:${targetLang}:${text}`;
      cache.set(cacheKey, {
        text: translatedText,
        quality,
        service: "deepl",
      });
    }

    return {
      text: translatedText,
      cached: false,
      quality,
      service: "deepl",
    } as any;
  } catch (error) {
    const err = error as Error;
    sharedLogger.error("DeepL fallback failed", { error: err.message });
    return { text, cached: false, quality: 0, service: "deepl" } as any;
  }
}

/**
 * Fallback translation using Google Cloud Translation API
 */
export async function tryGoogleTranslate(
  config: LLMConfig,
  cache: LRUCache<string, TranslationCacheEntry>,
  text: string,
  sourceLang: string,
  targetLang: string,
): Promise<TranslationResult> {
  const googleKey = config.googleApiKey ||
    Deno.env.get("GOOGLE_TRANSLATE_API_KEY");

  if (!googleKey) {
    sharedLogger.warn(
      "Google Translate API key not configured, skipping fallback",
    );
    return { text, cached: false, quality: 0, service: "google" } as any;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout

    const googleTargetLang = mapToGoogleLanguage(targetLang);
    const googleSourceLang = mapToGoogleLanguage(sourceLang);

    const response = await fetch(
      `https://translation.googleapis.com/language/translate/v2?key=${googleKey}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          q: text,
          source: googleSourceLang,
          target: googleTargetLang,
          format: "text",
        }),
        signal: controller.signal,
      },
    );

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text();
      sharedLogger.error("Google Translate API error", {
        status: response.status,
        error: errorText,
      });
      return { text, cached: false, quality: 0, service: "google" } as any;
    }

    const data = await response.json();
    const translatedText = data.data?.translations?.[0]?.translatedText;

    if (!translatedText || translatedText === text) {
      return { text, cached: false, quality: 0, service: "google" } as any;
    }

    // Google translations are high quality
    const quality = calculateQuality(text, translatedText);
    sharedLogger.info("Google Translate fallback success", {
      quality: quality.toFixed(2),
    });

    // Cache the result
    if (quality > 0.5) {
      const cacheKey = `${sourceLang}:${targetLang}:${text}`;
      cache.set(cacheKey, {
        text: translatedText,
        quality,
        service: "google",
      });
    }

    return {
      text: translatedText,
      cached: false,
      quality,
      service: "google",
    } as any;
  } catch (error) {
    const err = error as Error;
    sharedLogger.error("Google Translate fallback failed", {
      error: err.message,
    });
    return { text, cached: false, quality: 0, service: "google" } as any;
  }
}

/**
 * Fallback translation using Microsoft Translator API
 */
export async function tryMicrosoftTranslator(
  config: LLMConfig,
  cache: LRUCache<string, TranslationCacheEntry>,
  text: string,
  sourceLang: string,
  targetLang: string,
): Promise<TranslationResult> {
  const msKey = config.microsoftApiKey ||
    Deno.env.get("MICROSOFT_TRANSLATOR_API_KEY");
  const msRegion = config.microsoftRegion ||
    Deno.env.get("MICROSOFT_TRANSLATOR_REGION") ||
    "global";

  if (!msKey) {
    sharedLogger.warn(
      "Microsoft Translator API key not configured, skipping fallback",
    );
    return { text, cached: false, quality: 0, service: "microsoft" } as any;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout

    const msTargetLang = mapToMicrosoftLanguage(targetLang);
    const msSourceLang = mapToMicrosoftLanguage(sourceLang);

    const response = await fetch(
      `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=${msSourceLang}&to=${msTargetLang}`,
      {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": msKey,
          "Ocp-Apim-Subscription-Region": msRegion,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([{ text }]),
        signal: controller.signal,
      },
    );

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text();
      sharedLogger.error("Microsoft Translator API error", {
        status: response.status,
        error: errorText,
      });
      return { text, cached: false, quality: 0, service: "microsoft" } as any;
    }

    const data = await response.json();
    const translatedText = data?.[0]?.translations?.[0]?.text;

    if (!translatedText || translatedText === text) {
      return { text, cached: false, quality: 0, service: "microsoft" } as any;
    }

    // Microsoft translations are high quality
    const quality = calculateQuality(text, translatedText);
    sharedLogger.info("Microsoft Translator fallback success", {
      quality: quality.toFixed(2),
    });

    // Cache the result
    if (quality > 0.5) {
      const cacheKey = `${sourceLang}:${targetLang}:${text}`;
      cache.set(cacheKey, {
        text: translatedText,
        quality,
        service: "microsoft",
      });
    }

    return {
      text: translatedText,
      cached: false,
      quality,
      service: "microsoft",
    } as any;
  } catch (error) {
    const err = error as Error;
    sharedLogger.error("Microsoft Translator fallback failed", {
      error: err.message,
    });
    return { text, cached: false, quality: 0, service: "microsoft" } as any;
  }
}

/**
 * Fallback translation using Amazon Translate API
 */
export async function tryAmazonTranslate(
  config: LLMConfig,
  cache: LRUCache<string, TranslationCacheEntry>,
  text: string,
  sourceLang: string,
  targetLang: string,
): Promise<TranslationResult> {
  const awsAccessKeyId = config.awsAccessKeyId ||
    (await getSecret("AWS_ACCESS_KEY_ID")) || Deno.env.get("AWS_ACCESS_KEY_ID");
  const awsSecretAccessKey = config.awsSecretAccessKey ||
    (await getSecret("AWS_SECRET_ACCESS_KEY")) || Deno.env.get("AWS_SECRET_ACCESS_KEY");
  const awsRegion = config.awsRegion ||
    (await getSecret("AWS_REGION")) || Deno.env.get("AWS_REGION") ||
    "us-east-1";

  if (!awsAccessKeyId || !awsSecretAccessKey) {
    sharedLogger.warn(
      "AWS credentials not configured, skipping Amazon Translate fallback",
    );
    return { text, cached: false, quality: 0, service: "amazon" } as any;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout

    const amazonSourceLang = mapToAmazonLanguage(sourceLang);
    const amazonTargetLang = mapToAmazonLanguage(targetLang);

    const host = `translate.${awsRegion}.amazonaws.com`;
    const path = "/";
    const payload = JSON.stringify({
      SourceLanguageCode: amazonSourceLang,
      TargetLanguageCode: amazonTargetLang,
      Text: text,
    });

    const { headers } = await generateAwsSignature(
      "POST",
      "translate",
      awsRegion,
      host,
      path,
      payload,
      awsAccessKeyId,
      awsSecretAccessKey,
    );

    const response = await fetch(`https://${host}${path}`, {
      method: "POST",
      headers,
      body: payload,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text();
      sharedLogger.error("Amazon Translate API error", {
        status: response.status,
        error: errorText,
      });
      return { text, cached: false, quality: 0, service: "amazon" } as any;
    }

    const data = await response.json();
    const translatedText = data.TranslatedText;

    if (!translatedText || translatedText === text) {
      return { text, cached: false, quality: 0, service: "amazon" } as any;
    }

    // Amazon translations are high quality
    const quality = calculateQuality(text, translatedText);
    sharedLogger.info("Amazon Translate fallback success", {
      quality: quality.toFixed(2),
    });

    // Cache the result
    if (quality > 0.5) {
      const cacheKey = `${sourceLang}:${targetLang}:${text}`;
      cache.set(cacheKey, {
        text: translatedText,
        quality,
        service: "amazon",
      });
    }

    return {
      text: translatedText,
      cached: false,
      quality,
      service: "amazon",
    } as any;
  } catch (error) {
    const err = error as Error;
    sharedLogger.error("Amazon Translate fallback failed", {
      error: err.message,
    });
    return { text, cached: false, quality: 0, service: "amazon" } as any;
  }
}
