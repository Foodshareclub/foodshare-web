import { logAiUsage } from "../../_shared/ai-budget.ts";
import { getSecretSync } from "../../_shared/vault.ts";
import { logger } from "../../_shared/logger.ts";
import { getActivePrompt } from "../../_shared/prompts/registry.ts";
import type { CategoryPrediction, ClassificationInput } from "./classification.ts";

export const CLASSIFICATION_MODEL = "openai/gpt-oss-20b";
export const CLASSIFICATION_TIMEOUT_MS = 3500;
let rejectedKey: string | undefined;
let retryAfter = 0;
// Prompt bytes come from the versioned registry (t_2097cb84).
const systemPrompt = getActivePrompt("listing-classification").content;

const outputSchema = {
  type: "object",
  properties: {
    postType: { type: "string", enum: ["food", "thing", "wanted", "borrow", "unknown"] },
    confidence: { type: "number" },
    evidence: { type: "string" },
    mixed: { type: "boolean" },
  },
  required: ["postType", "confidence", "evidence", "mixed"],
  additionalProperties: false,
};

function redactContacts(text: string): string {
  return text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[contact removed]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[contact removed]");
}

/** One bounded inference using only title and description, without separate location/profile/image fields. */
export async function predictListingCategory(
  input: Pick<ClassificationInput, "title" | "description">,
  options: { apiKey?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<CategoryPrediction | null> {
  const apiKey = options.apiKey ?? getSecretSync("GROQ_API_KEY");
  if (!apiKey || apiKey === "PLACEHOLDER_CHANGE_ME") return null;
  if (apiKey === rejectedKey && Date.now() < retryAfter) return null;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? CLASSIFICATION_TIMEOUT_MS,
  );
  try {
    const response = await (options.fetch ?? fetch)(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        signal: controller.signal,
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: CLASSIFICATION_MODEL,
          temperature: 0,
          max_completion_tokens: 600,
          reasoning_effort: "low",
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: JSON.stringify({
                title: redactContacts(input.title.slice(0, 200)),
                description: redactContacts((input.description ?? "").slice(0, 3000)),
              }),
            },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "listing_category", strict: true, schema: outputSchema },
          },
        }),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403, 429].includes(response.status) || response.status >= 500) {
        rejectedKey = apiKey;
        retryAfter = Date.now() + ([401, 403].includes(response.status) ? 300_000 : 30_000);
      }
      logger.warn("Listing classification unavailable", { status: response.status });
      return null;
    }
    const data = await response.json();
    const choice = data?.choices?.[0];
    if (choice?.finish_reason !== "stop" || typeof choice?.message?.content !== "string") {
      return null;
    }
    const parsed = JSON.parse(choice.message.content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    // Metering only (design doc t_06350342 §3.2-8): ledger the classify
    // call (call-unit, server-side). Fire-and-forget — the helper swallows
    // every failure, so the bounded classification pattern is unchanged.
    void logAiUsage({
      feature: "classify",
      amount: 1,
      provider: "groq",
      model: CLASSIFICATION_MODEL,
    });
    return parsed as CategoryPrediction; // Policy layer validates bounds, enum and quoted evidence.
  } catch {
    logger.warn("Listing classification unavailable", {
      reason: controller.signal.aborted ? "timeout" : "provider_error",
    });
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
