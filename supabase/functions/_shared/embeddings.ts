/**
 * Multi-Provider Embedding Generator
 *
 * Production-grade embedding generation with graceful degradation:
 * - Primary: Zep.ai (1536 dimensions, optimized for RAG)
 * - Fallback: HuggingFace Inference API
 *
 * Features:
 * - Circuit breakers per provider
 * - Automatic fallback chain
 * - Request batching for efficiency
 * - Timeout handling with AbortController
 * - Structured logging and metrics
 *
 * @version 1.0.0
 */

import { logger } from "./logger.ts";
import { getCircuitStatus, withCircuitBreaker } from "./circuit-breaker.ts";
import { RETRY_PRESETS, withRetry } from "./retry.ts";
import { getSecretSync } from "./vault.ts";

// =============================================================================
// Configuration
// =============================================================================

export interface EmbeddingConfig {
  /** Target embedding dimensions (default: 1536 for Upstash Vector) */
  dimensions: number;
  /** Request timeout in ms (default: 30000) */
  timeoutMs: number;
  /** Enable provider fallback chain (default: true) */
  enableFallback: boolean;
  /** Circuit breaker failure threshold (default: 3) */
  circuitBreakerThreshold: number;
  /** Circuit breaker reset timeout in ms (default: 30000) */
  circuitBreakerResetMs: number;
}

const DEFAULT_CONFIG: EmbeddingConfig = {
  dimensions: 1536,
  timeoutMs: 30000,
  enableFallback: true,
  circuitBreakerThreshold: 3,
  circuitBreakerResetMs: 30000,
};

// =============================================================================
// Types
// =============================================================================

export interface EmbeddingResult {
  embedding: number[];
  provider: EmbeddingProvider;
  model: string;
  dimensions: number;
  latencyMs: number;
}

export interface BatchEmbeddingResult {
  embeddings: number[][];
  provider: EmbeddingProvider;
  model: string;
  dimensions: number;
  latencyMs: number;
}

export type EmbeddingProvider = "supabase_ai" | "zep" | "huggingface";

// The edge runtime can run `gte-small` locally through ONNX: no network hop,
// no API key and no per-token cost. api-v1-vector-search already uses it, and
// it is the provider that keeps semantic search working when the remote Z.AI
// account has no embedding entitlement (which answers HTTP 400, code 1211).
interface SupabaseAiSession {
  run(
    text: string,
    options?: { mean_pool?: boolean; normalize?: boolean },
  ): Promise<ArrayLike<number>>;
}

interface SupabaseAiGlobal {
  Supabase?: {
    ai?: {
      Session: new (model: string) => SupabaseAiSession;
    };
  };
}

interface ProviderConfig {
  name: EmbeddingProvider;
  envKey: string;
  model: string;
  dimensions: number;
  maxBatchSize: number;
  endpoint: string;
}

// Z.AI's embeddings API is the OpenAI-compatible route under /api/paas/v4.
// The old /api/v2/embeddings path does not exist, and the `zep-1` model name
// is not a Z.AI model: the endpoint answered with a body that had neither
// `embeddings` nor `data`, so the provider returned undefined and the caller
// died on `undefined.map` -- every semantic search answered 500.
const ZAI_EMBEDDING_ENDPOINT = "https://api.z.ai/api/paas/v4/embeddings";
const ZAI_EMBEDDING_MODEL = "embedding-3";

// Provider configurations - ordered by preference.
// Supabase.ai (local ONNX, always available in the edge runtime) → Z.AI (if
// the account is entitled) → HuggingFace (free fallback).
const PROVIDERS: ProviderConfig[] = [
  {
    name: "supabase_ai",
    envKey: "",
    model: "gte-small (edge-onnx)",
    dimensions: 384,
    maxBatchSize: 32,
    endpoint: "",
  },
  {
    name: "zep",
    envKey: "ZAI_API_KEY",
    model: ZAI_EMBEDDING_MODEL,
    dimensions: 1536,
    maxBatchSize: 100,
    endpoint: ZAI_EMBEDDING_ENDPOINT,
  },
  {
    name: "huggingface",
    envKey: "HUGGINGFACE_ACCESS_TOKEN",
    model: "BAAI/bge-small-en-v1.5",
    dimensions: 384, // Will be padded to 1536
    maxBatchSize: 32,
    endpoint: "https://router.huggingface.co/hf-inference/models",
  },
];

// =============================================================================
// Embedding Error
// =============================================================================

export class EmbeddingError extends Error {
  constructor(
    message: string,
    public readonly provider: EmbeddingProvider | "all",
    public readonly code: string,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "EmbeddingError";
  }
}

// =============================================================================
// Provider-Specific Implementations
// =============================================================================

let edgeAiSession: SupabaseAiSession | null = null;

/** The local ONNX session, or null when the runtime does not expose it. */
function getEdgeAiSession(): SupabaseAiSession | null {
  if (edgeAiSession) return edgeAiSession;
  const globalSupabase = globalThis as unknown as SupabaseAiGlobal;
  if (typeof globalSupabase.Supabase?.ai?.Session === "undefined") return null;
  try {
    edgeAiSession = new globalSupabase.Supabase.ai.Session("gte-small");
  } catch {
    edgeAiSession = null;
  }
  return edgeAiSession;
}

async function generateEdgeEmbedding(texts: string[]): Promise<number[][]> {
  const session = getEdgeAiSession();
  if (!session) {
    throw new EmbeddingError(
      "Supabase.ai is not available in this runtime",
      "supabase_ai",
      "UNAVAILABLE",
      false,
    );
  }
  const outputs = await Promise.all(
    texts.map((text) => session.run(text, { mean_pool: true, normalize: true })),
  );
  return outputs.map((output) => Array.from(output));
}

async function generateZepEmbedding(
  texts: string[],
  apiKey: string,
  timeoutMs: number,
): Promise<number[][]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(ZAI_EMBEDDING_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: ZAI_EMBEDDING_MODEL,
        input: texts,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!response.ok) {
      const errorText = await response.text();
      throw new EmbeddingError(
        `Zep API error: ${response.status} - ${errorText}`,
        "zep",
        `HTTP_${response.status}`,
        response.status >= 500 || response.status === 429,
      );
    }

    const data = await response.json() as {
      data?: Array<{ embedding?: number[] }>;
      embeddings?: number[][];
    };
    // Accept the OpenAI-compatible `data[].embedding` shape and the older
    // top-level `embeddings` shape, then prove the result is complete. A
    // missing or short batch is an error with a name, not a TypeError in
    // the caller.
    const rows = Array.isArray(data.embeddings)
      ? data.embeddings
      : Array.isArray(data.data)
      ? data.data.map((item) => item?.embedding)
      : [];
    if (
      rows.length !== texts.length ||
      rows.some((row) => !Array.isArray(row) || row.length === 0)
    ) {
      throw new EmbeddingError(
        `Z.AI returned ${rows.length} usable embeddings for ${texts.length} inputs`,
        "zep",
        "INVALID_RESPONSE",
        false,
      );
    }
    return rows as number[][];
  } catch (error) {
    clearTimeout(timeout);

    if (error instanceof EmbeddingError) throw error;

    if (error instanceof Error && error.name === "AbortError") {
      throw new EmbeddingError("Zep request timeout", "zep", "TIMEOUT", true);
    }

    throw new EmbeddingError(
      `Zep request failed: ${error instanceof Error ? error.message : String(error)}`,
      "zep",
      "NETWORK_ERROR",
      true,
    );
  }
}

async function generateHuggingFaceEmbedding(
  texts: string[],
  apiKey: string,
  timeoutMs: number,
): Promise<number[][]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Use BAAI/bge-small-en-v1.5 - a dedicated embedding model (384 dimensions)
    const modelId = "BAAI/bge-small-en-v1.5";
    // Use the new HuggingFace Router endpoint for Inference API
    const response = await fetch(
      `https://router.huggingface.co/hf-inference/models/${modelId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          inputs: texts,
        }),
        signal: controller.signal,
      },
    );

    clearTimeout(timeout);

    if (!response.ok) {
      const errorText = await response.text();
      throw new EmbeddingError(
        `HuggingFace API error: ${response.status} - ${errorText}`,
        "huggingface",
        `HTTP_${response.status}`,
        response.status >= 500 || response.status === 429 ||
          response.status === 503,
      );
    }

    const data = await response.json();

    // HuggingFace returns raw embeddings - may need mean pooling for sentence-transformers
    // The output shape can vary: either [[...embeddings...]] or [[[token_embeddings]]]
    const embeddings: number[][] = Array.isArray(data[0][0])
      ? data.map((item: number[][]) => meanPool(item))
      : data;

    return embeddings;
  } catch (error) {
    clearTimeout(timeout);

    if (error instanceof EmbeddingError) throw error;

    if (error instanceof Error && error.name === "AbortError") {
      throw new EmbeddingError(
        "HuggingFace request timeout",
        "huggingface",
        "TIMEOUT",
        true,
      );
    }

    throw new EmbeddingError(
      `HuggingFace request failed: ${error instanceof Error ? error.message : String(error)}`,
      "huggingface",
      "NETWORK_ERROR",
      true,
    );
  }
}

/**
 * Mean pooling for token embeddings
 */
function meanPool(tokenEmbeddings: number[][]): number[] {
  if (tokenEmbeddings.length === 0) return [];

  const dim = tokenEmbeddings[0].length;
  const result = Array.from({ length: dim }, () => 0);

  for (const embedding of tokenEmbeddings) {
    for (let i = 0; i < dim; i++) {
      result[i] += embedding[i];
    }
  }

  const count = tokenEmbeddings.length;
  for (let i = 0; i < dim; i++) {
    result[i] /= count;
  }

  return result;
}

/**
 * Pad or truncate embedding to target dimensions
 */
function normalizeEmbeddingDimensions(
  embedding: number[],
  targetDim: number,
): number[] {
  if (embedding.length === targetDim) {
    return embedding;
  }

  if (embedding.length > targetDim) {
    // Truncate to target dimensions
    return embedding.slice(0, targetDim);
  }

  // Pad with zeros to reach target dimensions
  const padded = [...embedding];
  while (padded.length < targetDim) {
    padded.push(0);
  }
  return padded;
}

// =============================================================================
// Main Embedding Service
// =============================================================================

let config: EmbeddingConfig = { ...DEFAULT_CONFIG };

/**
 * Configure the embedding service
 */
export function configureEmbeddings(options: Partial<EmbeddingConfig>): void {
  config = { ...config, ...options };
}

/**
 * Generate embedding for a single text
 */
export async function generateEmbedding(
  text: string,
  options?: Partial<EmbeddingConfig>,
): Promise<EmbeddingResult> {
  const result = await generateEmbeddings([text], options);
  return {
    embedding: result.embeddings[0],
    provider: result.provider,
    model: result.model,
    dimensions: result.dimensions,
    latencyMs: result.latencyMs,
  };
}

/**
 * Generate embeddings for multiple texts (batched)
 */
export async function generateEmbeddings(
  texts: string[],
  options?: Partial<EmbeddingConfig>,
): Promise<BatchEmbeddingResult> {
  const effectiveConfig = { ...config, ...options };
  const startTime = performance.now();

  // Sanitize input texts
  const sanitizedTexts = texts.map((t) => sanitizeText(t));

  // Try each provider in the fallback chain
  const errors: Error[] = [];

  for (const provider of PROVIDERS) {
    const apiKey = provider.envKey ? (getSecretSync(provider.envKey) ?? "") : "";

    if (provider.name === "supabase_ai") {
      if (!getEdgeAiSession()) {
        logger.debug("Skipping supabase_ai: the runtime has no ONNX session");
        continue;
      }
    } else if (!apiKey) {
      logger.debug(`Skipping ${provider.name}: API key not configured`);
      continue;
    }

    try {
      const embeddings = await withCircuitBreaker(
        `embedding-${provider.name}`,
        async () => {
          return await withRetry(
            async () => {
              switch (provider.name) {
                case "supabase_ai":
                  return await generateEdgeEmbedding(sanitizedTexts);
                case "zep":
                  return await generateZepEmbedding(
                    sanitizedTexts,
                    apiKey,
                    effectiveConfig.timeoutMs,
                  );
                case "huggingface":
                  return await generateHuggingFaceEmbedding(
                    sanitizedTexts,
                    apiKey,
                    effectiveConfig.timeoutMs,
                  );
                default:
                  throw new Error(`Unknown provider: ${provider.name}`);
              }
            },
            {
              ...RETRY_PRESETS.quick,
              maxRetries: 2,
              shouldRetry: (error) => {
                return error instanceof EmbeddingError && error.retryable;
              },
            },
          );
        },
        {
          failureThreshold: effectiveConfig.circuitBreakerThreshold,
          resetTimeoutMs: effectiveConfig.circuitBreakerResetMs,
        },
      );

      // Normalize dimensions if needed
      const normalizedEmbeddings = embeddings.map((e) =>
        normalizeEmbeddingDimensions(e, effectiveConfig.dimensions)
      );

      const latencyMs = Math.round(performance.now() - startTime);

      logger.info(`Embeddings generated via ${provider.name}`, {
        provider: provider.name,
        count: texts.length,
        latencyMs,
        dimensions: effectiveConfig.dimensions,
      });

      return {
        embeddings: normalizedEmbeddings,
        provider: provider.name,
        model: provider.model,
        dimensions: effectiveConfig.dimensions,
        latencyMs,
      };
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
      logger.warn(`Embedding provider ${provider.name} failed`, {
        provider: provider.name,
        error: error instanceof Error ? error.message : String(error),
      });

      if (!effectiveConfig.enableFallback) {
        throw error;
      }
    }
  }

  // All providers failed
  const latencyMs = Math.round(performance.now() - startTime);
  logger.error(
    "All embedding providers failed",
    new Error("Embedding generation failed"),
    {
      latencyMs,
      textCount: texts.length,
      errors: errors.map((e) => e.message),
    },
  );

  throw new EmbeddingError(
    `All embedding providers failed: ${errors.map((e) => e.message).join("; ")}`,
    "all",
    "ALL_PROVIDERS_FAILED",
    false,
  );
}

/**
 * Sanitize text for embedding
 * - Remove excessive whitespace
 * - Truncate to reasonable length
 * - Remove null bytes
 */
function sanitizeText(text: string): string {
  return text
    .replace(/\0/g, "") // Remove null bytes
    .replace(/\s+/g, " ") // Normalize whitespace
    .trim()
    .slice(0, 8192); // Max 8K characters
}

/**
 * Get health status of embedding providers
 */
export function getEmbeddingHealth(): Record<
  EmbeddingProvider,
  {
    configured: boolean;
    circuitState: string;
    healthy: boolean;
  }
> {
  const result: Record<
    EmbeddingProvider,
    { configured: boolean; circuitState: string; healthy: boolean }
  > = {} as Record<
    EmbeddingProvider,
    { configured: boolean; circuitState: string; healthy: boolean }
  >;

  for (const provider of PROVIDERS) {
    const configured = provider.name === "supabase_ai"
      ? getEdgeAiSession() !== null
      : !!getSecretSync(provider.envKey);
    const circuitStatus = getCircuitStatus(`embedding-${provider.name}`);

    result[provider.name] = {
      configured,
      circuitState: circuitStatus?.state || "closed",
      healthy: configured && (circuitStatus?.state || "closed") !== "open",
    };
  }

  return result;
}

/**
 * Get the first available (healthy) provider
 */
export function getActiveProvider(): EmbeddingProvider | null {
  for (const provider of PROVIDERS) {
    const configured = provider.name === "supabase_ai"
      ? getEdgeAiSession() !== null
      : !!getSecretSync(provider.envKey);
    const circuitStatus = getCircuitStatus(`embedding-${provider.name}`);

    if (configured && circuitStatus?.state !== "open") {
      return provider.name;
    }
  }

  return null;
}
