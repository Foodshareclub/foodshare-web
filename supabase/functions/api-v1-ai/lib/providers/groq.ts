/**
 * Groq Chat Provider
 *
 * OpenAI-compatible chat completions via Groq.
 * Extracted from `api-v1-ai/index.ts` — no logic changes.
 */

import { ServerError } from "../../../_shared/errors.ts";
import { getGroqKey, getLocalAiApiKey, getLocalAiBaseUrl, getLocalAiModel } from "../config.ts";

async function callOpenAiCompatible(
  url: string,
  apiKey: string,
  provider: string,
  messages: unknown[],
  model: string,
  temp: number,
  maxTokens?: number,
  signal?: AbortSignal,
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(url, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model,
      messages,
      temperature: temp,
      max_tokens: maxTokens,
    }),
  });

  if (!res.ok) throw new ServerError(`${provider} error: ${res.status}`);
  // deno-lint-ignore no-explicit-any
  const data: any = await res.json();

  return {
    id: data.id,
    model: data.model,
    // deno-lint-ignore no-explicit-any
    choices: data.choices.map((c: any) => ({
      message: c.message,
      finishReason: c.finish_reason,
    })),
    usage: {
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
      totalTokens: data.usage?.total_tokens ?? 0,
    },
    provider,
  };
}

export async function groqChat(
  messages: unknown[],
  model: string,
  temp: number,
  maxTokens: number | undefined,
  beforeCloudRequest: () => Promise<void>,
) {
  const localBaseUrl = getLocalAiBaseUrl();
  if (localBaseUrl) {
    try {
      return await callOpenAiCompatible(
        `${localBaseUrl}/chat/completions`,
        getLocalAiApiKey(),
        "local",
        messages,
        getLocalAiModel() || model,
        temp,
        maxTokens,
        AbortSignal.timeout(10_000),
      );
    } catch {
      // Fall back to Groq when the local Tailscale endpoint is unreachable or times out.
    }
  }

  await beforeCloudRequest();
  return await callOpenAiCompatible(
    "https://api.groq.com/openai/v1/chat/completions",
    getGroqKey(),
    "groq",
    messages,
    model,
    temp,
    maxTokens,
  );
}
