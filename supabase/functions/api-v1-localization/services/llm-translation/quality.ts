/**
 * Translation quality scoring and content-format helpers (extracted
 * from llm-translation.ts; pure functions).
 */

import { logger as sharedLogger } from "../../../_shared/logger.ts";

/**
 * Detect if text contains HTML formatting
 */
export function detectContentFormat(text: string): "html" | "plain" {
  const htmlTags = /<(p|br|div|span|a|ul|li|ol|h[1-6]|strong|em|b|i)[^>]*>/i;
  return htmlTags.test(text) ? "html" : "plain";
}

/**
 * Enhanced context for food-sharing posts
 */
export function getEnhancedContext(_contentType: string, text: string): string {
  const baseContext = "food-sharing platform where people share surplus food";

  // Detect content characteristics
  const hasFood = /\b(food|meal|bread|fruit|vegetable|meat|dairy|snack|drink|beverage)\b/i
    .test(
      text,
    );
  const hasLocation = /\b(pickup|location|address|street|avenue|road)\b/i
    .test(text);
  const hasTime = /\b(today|tomorrow|tonight|morning|afternoon|evening|expires|expiry)\b/i
    .test(
      text,
    );

  let context = baseContext;
  if (hasFood) context += ", describing food items";
  if (hasLocation) context += ", mentioning pickup location";
  if (hasTime) context += ", with time-sensitive information";

  // Add HTML preservation instruction if content contains HTML
  const format = detectContentFormat(text);
  if (format === "html") {
    context +=
      ". CRITICAL: Preserve all HTML tags exactly (<p>, <br>, <a href>, etc.). Only translate the text content between tags, never modify or remove the tags themselves.";
  }

  return context;
}

/**
 * Calculate quality score based on translation characteristics
 */
export function calculateQuality(original: string, translated: string): number {
  // Base quality
  let quality = 0.95;

  // Penalize if translation is identical to original (likely failed)
  if (original === translated) quality = 0.1;

  // Penalize if translation is much shorter or longer (likely hallucination)
  const lengthRatio = translated.length / original.length;
  if (lengthRatio < 0.5 || lengthRatio > 2.0) quality *= 0.7;

  // Penalize if translation contains JSON artifacts
  if (translated.includes("{") || translated.includes('"translation"')) {
    quality *= 0.5;
  }

  // Bonus for reasonable length
  if (lengthRatio >= 0.7 && lengthRatio <= 1.5) {
    quality = Math.min(1.0, quality + 0.05);
  }

  // Check HTML preservation
  const originalFormat = detectContentFormat(original);
  if (originalFormat === "html") {
    const originalTags = (original.match(/<[^>]+>/g) || []).sort().join(",");
    const translatedTags = (translated.match(/<[^>]+>/g) || []).sort().join(
      ",",
    );

    if (originalTags !== translatedTags) {
      quality *= 0.5; // Penalize if HTML structure changed
      sharedLogger.warn("HTML structure changed during translation", {
        expectedTags: originalTags.split(",").length,
        gotTags: translatedTags.split(",").length,
      });
    }
  }

  return quality;
}
