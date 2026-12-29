import { logger } from "../../_shared/logger.ts";
/**
 * Get Translations Handler (Simplified)
 *
 * Fetches pre-translated content from database.
 * Backend jobs (backfill-forum-posts, process-queue) handle translation.
 * Apps just fetch what's already translated.
 *
 * POST /localization/get-translations
 * {
 *   "contentType": "post" | "challenge" | "forum_post",
 *   "contentIds": ["123", "456", ...],
 *   "locale": "ru",
 *   "fields": ["title", "description"]  // optional
 * }
 */

import { getSupabaseClient } from "../../_shared/supabase.ts";

interface GetTranslationsRequest {
  contentType: "post" | "challenge" | "forum_post";
  contentIds: string[];
  locale: string;
  fields?: string[];
}

interface TranslationResult {
  [field: string]: string | null;
}

// Supported locales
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

// Field mappings for different content types
const CONTENT_FIELD_MAPPINGS: Record<string, Record<string, string>> = {
  post: { title: "post_name", description: "post_description" },
  challenge: { title: "challenge_title", description: "challenge_description" },
  forum_post: { title: "forum_post_name", content: "forum_post_description" },
};

// Table names for different content types
const CONTENT_TABLES = {
  post: "posts",
  challenge: "challenges",
  forum_post: "forum",
} as const;

/** Public reads must never surface a row that is not published. */
const CONTENT_PUBLISHED_COLUMNS = {
  post: "is_active",
  challenge: "challenge_published",
  forum_post: "forum_published",
} as const;

type PublishedFilterQuery<Q> = {
  eq(column: string, value: boolean): Q;
};

export function applyPublishedFilter<Q extends PublishedFilterQuery<Q>>(
  query: Q,
  contentType: GetTranslationsRequest["contentType"],
): Q {
  return query.eq(CONTENT_PUBLISHED_COLUMNS[contentType], true);
}

/**
 * Create SHA-256 hash of text (for DB lookup)
 */
async function hashText(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default async function getTranslationsHandler(
  req: Request,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Method not allowed. Use POST.",
      }),
      {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }

  try {
    const body: GetTranslationsRequest = await req.json();
    const {
      contentType,
      contentIds,
      locale,
      fields = ["title", "description"],
    } = body;

    // Validate content type
    if (
      !contentType || !["post", "challenge", "forum_post"].includes(contentType)
    ) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Invalid contentType. Must be 'post', 'challenge', or 'forum_post'.",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Return empty for English
    if (locale === "en") {
      const emptyTranslations: Record<string, TranslationResult> = {};
      for (const id of contentIds || []) {
        emptyTranslations[id] = {};
        for (const field of fields) {
          emptyTranslations[id][field] = null;
        }
      }
      return new Response(
        JSON.stringify({
          success: true,
          translations: emptyTranslations,
          locale: "en",
          fromDatabase: 0,
          notFound: contentIds?.length || 0,
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Validate locale
    if (!locale || !SUPPORTED_LOCALES.includes(locale)) {
      return new Response(
        JSON.stringify({
          success: false,
          error: `Unsupported locale: ${locale}`,
          supportedLocales: SUPPORTED_LOCALES,
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Validate content IDs
    if (!contentIds || !Array.isArray(contentIds) || contentIds.length === 0) {
      return new Response(
        JSON.stringify({
          success: true,
          translations: {},
          locale,
          fromDatabase: 0,
          notFound: 0,
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Limit batch size
    const maxBatchSize = 50;
    const limitedIds = contentIds.slice(0, maxBatchSize);

    // Initialize Supabase client
    const supabase = getSupabaseClient();

    // Results tracking
    const translations: Record<string, TranslationResult> = {};
    let fromDatabase = 0;

    const tableName = CONTENT_TABLES[contentType];
    const fieldMapping = CONTENT_FIELD_MAPPINGS[contentType];

    // Build select columns
    const selectColumns = ["id", ...Object.values(fieldMapping)].join(", ");

    // Fetch source content from database. The service-role client bypasses
    // RLS, so apply the publication rule here or a caller can read an
    // unpublished post, challenge or forum post by guessing its ID.
    const { data: sourceContent, error: sourceError } = await applyPublishedFilter(
      supabase
        .from(tableName)
        .select(selectColumns)
        .in("id", limitedIds.map((id) => parseInt(id, 10))),
      contentType,
    );

    if (sourceError) {
      logger.error("Failed to fetch source content", sourceError);
      return new Response(
        JSON.stringify({
          success: false,
          error: `Failed to fetch source content: ${sourceError.message}`,
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    if (sourceContent && sourceContent.length > 0) {
      const hashesByField = new Map<string, string>();
      const uniqueHashes = new Set<string>();

      for (const item of sourceContent) {
        const contentId = String((item as any).id);
        translations[contentId] = {};

        for (const field of fields) {
          const dbColumn = fieldMapping[field];
          const sourceText = (item as any)[dbColumn];

          if (!sourceText || sourceText.trim().length === 0) {
            translations[contentId][field] = null;
            continue;
          }

          const contentHash = await hashText(sourceText);
          hashesByField.set(`${contentId}\u0000${field}`, contentHash);
          uniqueHashes.add(contentHash);
        }
      }

      // One batched lookup replaces one query per item and field. A 50-item
      // request with two fields used up to 100 sequential round trips.
      const translatedByHash = new Map<string, string>();
      if (uniqueHashes.size > 0) {
        const { data: dbTranslations, error: dbError } = await supabase
          .from("dynamic_content_translations")
          .select("content_hash, translated_text")
          .in("content_hash", [...uniqueHashes])
          .eq("target_locale", locale)
          .gt("expires_at", new Date().toISOString());

        if (dbError) {
          logger.warn("Failed to batch-load translations", {
            error: dbError.message,
            code: dbError.code,
            details: dbError.details,
            hint: dbError.hint,
          });
        } else {
          for (const row of dbTranslations ?? []) {
            const record = row as {
              content_hash: string;
              translated_text: string | null;
            };
            if (record.translated_text) {
              translatedByHash.set(
                record.content_hash,
                record.translated_text,
              );
            }
          }
        }
      }

      for (const item of sourceContent) {
        const contentId = String((item as any).id);
        for (const field of fields) {
          const contentHash = hashesByField.get(`${contentId}\u0000${field}`);
          const translated = contentHash ? translatedByHash.get(contentHash) : undefined;
          if (translated) {
            translations[contentId][field] = translated;
            fromDatabase++;
          } else {
            // No translation found — the backend will translate it later.
            translations[contentId][field] = null;
          }
        }
      }
    }

    // Initialize any remaining IDs not found in source table
    for (const contentId of limitedIds) {
      if (!translations[contentId]) {
        translations[contentId] = {};
        for (const field of fields) {
          translations[contentId][field] = null;
        }
      }
    }

    const notFound = Object.values(translations).filter(
      (t) => Object.values(t).every((v) => v === null),
    ).length;

    logger.debug("Get translations completed", {
      itemCount: limitedIds.length,
      fromDatabase,
      notFound,
      locale,
    });

    return new Response(
      JSON.stringify({
        success: true,
        translations,
        locale,
        fromDatabase,
        notFound,
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    logger.error("Get translations error", error as Error);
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
