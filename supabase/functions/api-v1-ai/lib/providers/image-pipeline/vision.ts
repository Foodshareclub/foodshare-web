/**
 * AI vision adapters — Studio/OpenAI GPT-4V and Gemini (inline bytes), with
 * the shared answer parser (extracted from image-pipeline.ts;
 * behavior-preserving).
 */

import { ServerError } from "../../../../_shared/errors.ts";
import { getGeminiVisionModel } from "../../config.ts";

function bytesToBase64(bytes: Uint8Array): string {
  // Chunked: a 10MB spread into String.fromCharCode would overflow the stack.
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface VisionAnswers {
  is_real_photo: boolean;
  matches_listing: boolean;
  signage_matches_name: boolean;
  is_outdoor_physical: boolean;
  score: number;
  description: string;
}

function parseVisionAnswers(raw: string): VisionAnswers {
  const cleaned = raw.trim()
    .replace(/^```[a-zA-Z]*\s*/, "")
    .replace(/```\s*$/, "")
    .trim();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new ServerError("Vision model returned unparseable JSON");
  }
  const score = Math.max(0, Math.min(1, Number(parsed.score) || 0));
  return {
    is_real_photo: parsed.is_real_photo === true,
    matches_listing: parsed.matches_listing === true,
    signage_matches_name: parsed.signage_matches_name === true,
    is_outdoor_physical: parsed.is_outdoor_physical === true,
    score,
    description: String(parsed.description ?? "").slice(0, 300),
  };
}

export async function verifyWithOpenAI(
  imageUrl: string,
  prompt: string,
  apiKey: string,
  endpoint = { url: "https://api.openai.com/v1/chat/completions", model: "gpt-4o" },
): Promise<VisionAnswers> {
  const resp = await fetch(endpoint.url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: endpoint.model,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: imageUrl, detail: "low" } },
        ],
      }],
      max_tokens: 300,
      temperature: 0.1,
      response_format: { type: "json_object" },
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new ServerError(`OpenAI vision error ${resp.status}: ${text.slice(0, 150)}`);
  }

  const data = await resp.json();
  const content = String(data.choices?.[0]?.message?.content ?? "{}");
  return parseVisionAnswers(content);
}

export async function verifyWithGemini(
  bytes: Uint8Array,
  format: "jpeg" | "png" | "webp",
  prompt: string,
  apiKey: string,
): Promise<VisionAnswers> {
  const model = getGeminiVisionModel();
  const mime = format === "png" ? "image/png" : format === "webp" ? "image/webp" : "image/jpeg";
  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            // The actually-fetched bytes (base64). Gemini cannot fetch a URL
            // from a text part, and an empty inline_data verifies nothing —
            // it hallucinates a pass. (Close criterion (d).)
            { inline_data: { mime_type: mime, data: bytesToBase64(bytes) } },
          ],
        }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 300,
          responseMimeType: "application/json",
          ...(model === "gemini-3.5-flash-lite" && {
            thinkingConfig: { thinkingLevel: "minimal" },
          }),
        },
      }),
      signal: AbortSignal.timeout(30_000),
    },
  );

  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new ServerError(`Gemini vision error ${resp.status}: ${text.slice(0, 150)}`);
  }

  const data = await resp.json();
  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .map((part: { text?: string; thought?: boolean }) => part.thought ? "" : part.text ?? "")
    .join("");
  return parseVisionAnswers(text);
}
