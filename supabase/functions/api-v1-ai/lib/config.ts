/**
 * AI Configuration
 *
 * Version, provider key accessors, and cache bounds.
 * Extracted from `api-v1-ai/index.ts` — no changes.
 */

import { getSecretSync } from "../../_shared/vault.ts";

export const VERSION = "1.0.0";

export const getGroqKey = () => getSecretSync("GROQ_API_KEY") || "";
export const getZaiKey = () => getSecretSync("ZAI_API_KEY") || "";
export const getHfKey = () => getSecretSync("HUGGINGFACE_ACCESS_TOKEN") || "";
export const getLocalAiBaseUrl = () =>
  (getSecretSync("LOCAL_AI_BASE_URL") || "").replace(/\/+$/, "");
export const getLocalAiApiKey = () => getSecretSync("LOCAL_AI_API_KEY") || "";
export const getLocalAiModel = () => getSecretSync("LOCAL_AI_MODEL") || "";

export const HF_CACHE_TTL = 3600000; // 1 hour
export const MAX_INFERENCE_CACHE_SIZE = 200;
