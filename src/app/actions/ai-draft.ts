"use server";

import { type ActionResult, createError, failure, success, unauthorizedError, validationError } from "@/lib/errors";
import { buildDraftSystemPrompt, DRAFT_MODEL, findInventedClaims } from "@/lib/ai/listing-draft-guard";
import { aiDraftLimiter } from "@/lib/security/sharedRateLimit";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";

// ============================================================================
// Types
// ============================================================================

interface DraftResult {
  title: string;
  description: string;
}

// ============================================================================
// Validation
// ============================================================================

const draftSchema = z.object({
  images: z
    .array(z.string().startsWith("data:image/"))
    .min(1, "At least one image is required")
    .max(4, "Maximum 4 images"),
  postType: z.string().min(1, "Post type is required"),
});

// ============================================================================
// Server Action
// ============================================================================

export async function generateListingDraft(images: string[], postType: string): Promise<ActionResult<DraftResult>> {
  // Auth check
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return failure(unauthorizedError("You must be signed in to use AI drafting"));
  }

  // Rate limit — the counter is shared across web instances (see
  // src/lib/security/sharedRateLimit.ts): 10 drafts per hour per user
  const limit = await aiDraftLimiter.check(user.id);
  if (!limit.success) {
    if (limit.reason === "unavailable") {
      return failure(createError("SERVICE_UNAVAILABLE", "Service temporarily unavailable. Please try again later."));
    }
    return failure(createError("RATE_LIMIT", "You've reached the AI draft limit. Please try again later."));
  }

  // Validate input
  const parsed = draftSchema.safeParse({ images, postType });
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || "Invalid input";
    return failure(validationError(firstError));
  }

  // Build vision message content
  const content: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [
    {
      type: "text",
      text: "Please analyze these images and generate a title and description for this community listing.",
    },
    ...parsed.data.images.map((dataUrl) => ({
      type: "image_url" as const,
      image_url: { url: dataUrl },
    })),
  ];

  // Call Groq API
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    console.error("[ai-draft] GROQ_API_KEY is not configured");
    return failure(createError("INTERNAL_ERROR", "AI drafting is not available. Please try again later."));
  }

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: DRAFT_MODEL,
        messages: [
          { role: "system", content: buildDraftSystemPrompt(parsed.data.postType) },
          { role: "user", content },
        ],
        response_format: { type: "json_object" },
        temperature: 0.7,
        max_tokens: 500,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      console.error("[ai-draft] Groq API error:", response.status, errorText);
      return failure(createError("INTERNAL_ERROR", "AI service is temporarily unavailable. Please try again."));
    }

    const data = await response.json();
    const messageContent = data.choices?.[0]?.message?.content;

    if (!messageContent) {
      console.error("[ai-draft] Empty response from Groq");
      return failure(createError("INTERNAL_ERROR", "AI returned an empty response. Please try again."));
    }

    const parsed_response = JSON.parse(messageContent) as {
      title?: string;
      description?: string;
    };

    if (!parsed_response.title || !parsed_response.description) {
      console.error("[ai-draft] Invalid JSON structure from Groq:", messageContent);
      return failure(createError("INTERNAL_ERROR", "AI returned an unexpected format. Please try again."));
    }

    // Hallucination guard (t_00c2b8a3): the draft may only restate what the
    // listing inputs (photos + author-declared category) support. Claims the
    // model cannot verify from the photos — health, origin, freshness — fail
    // closed: the author is asked to re-shoot or write the description, never
    // served an invented one.
    const claims = [
      ...findInventedClaims(parsed_response.title, parsed.data.postType),
      ...findInventedClaims(parsed_response.description, parsed.data.postType),
    ];
    if (claims.length > 0) {
      console.warn(
        "[ai-draft] rejected draft with unverifiable claims:",
        claims.map((claim) => `${claim.category}:${claim.match}`).join(", "),
      );
      return failure(
        createError(
          "VALIDATION_ERROR",
          "The AI draft described things the photos cannot show (such as health, origin, or freshness details). " +
            "Please try again with clearer photos, or write the title and description yourself.",
        ),
      );
    }

    return success({
      title: parsed_response.title.slice(0, 100),
      description: parsed_response.description.slice(0, 500),
    });
  } catch (error) {
    console.error("[ai-draft] Error:", error);
    return failure(createError("INTERNAL_ERROR", "Failed to generate draft. Please try again."));
  }
}
