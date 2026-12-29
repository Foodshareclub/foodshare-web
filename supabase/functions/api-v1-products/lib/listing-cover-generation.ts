/** Z.ai is used only after licensed reference search is exhausted. */
import { isAiCoverGenerationEnabled, type KillSwitchCheck } from "../../_shared/ai-kill-switch.ts";
import { ServiceUnavailableError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { getActivePrompt } from "../../_shared/prompts/registry.ts";
import { getSecret } from "../../_shared/vault.ts";
import type { CoverInput } from "./listing-cover.ts";
import { coverSearchContext } from "./listing-cover-search.ts";

export const COVER_GENERATION_MODEL = "glm-image";
const ZAI_API_URL = "https://api.z.ai/api/paas/v4";
const ASYNC_POLL_INTERVAL_MS = 3_000;
type ZaiGeneratedCover = { imageUrl: string; model: string };

export type GeneratedCover =
  | ZaiGeneratedCover
  | { bytes: Uint8Array; model: string; provider: "huggingface" };

export async function generateListingCover(
  input: CoverInput,
  options: {
    apiKey?: string;
    beforeCloudRequest?: () => Promise<void>;
    fetch?: typeof fetch;
    timeoutMs?: number;
    background?: boolean;
    /** Test/eval seam: pins the kill-switch state without a database read. */
    killSwitchCheck?: KillSwitchCheck;
  } = {},
): Promise<ZaiGeneratedCover> {
  // Kill switch (t_e1ef9266): feature_flags.ai_cover_generation_enabled,
  // fail-closed. Disabled => ServiceUnavailableError; the cover ladder then
  // falls through to its deterministic catalog/title-card floor.
  if (!(await isAiCoverGenerationEnabled(options.killSwitchCheck))) {
    throw new ServiceUnavailableError("AI cover generation is disabled by feature flag");
  }
  const apiKey = options.apiKey ?? await getSecret("ZAI_API_KEY");
  if (!apiKey) throw new ServiceUnavailableError("Cover generation is not configured", 30_000);
  // Treat listing text as data, retain multilingual context and remove contact data.
  // Prompt bytes come from the versioned registry (t_2097cb84); the listing
  // JSON is appended after the data-channel marker as an untrusted payload.
  const prompt = [getActivePrompt("listing-cover").content, coverSearchContext(input)].join("\n");
  await options.beforeCloudRequest?.();
  try {
    const send = options.fetch ?? fetch;
    const signal = AbortSignal.timeout(options.timeoutMs ?? 25_000);
    const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
    const response = await send(
      `${ZAI_API_URL}${options.background ? "/async" : ""}/images/generations`,
      {
        method: "POST",
        redirect: "error",
        headers,
        body: JSON.stringify({
          model: COVER_GENERATION_MODEL,
          prompt,
          size: "1280x1280",
          ...(options.background ? {} : { quality: "standard" }),
        }),
        signal,
      },
    );
    // Never propagate provider bodies: they may echo prompts or signed URLs.
    if (!response.ok) {
      logger.warn("Listing image provider rejected generation", { status: response.status });
      throw new Error("provider response rejected");
    }
    const document = await response.json() as { id?: unknown; data?: { url?: unknown }[] };
    let value = document.data?.[0]?.url;
    if (options.background) {
      if (typeof document.id !== "string" || !/^[\w-]{1,256}$/.test(document.id)) {
        throw new Error("invalid image task");
      }
      const resultUrl = `${ZAI_API_URL}/async-result/${document.id}`;
      while (true) {
        signal.throwIfAborted();
        const result = await send(resultUrl, { headers, signal, redirect: "error" });
        if (!result.ok) {
          logger.warn("Listing image provider rejected task status request", {
            status: result.status,
          });
          throw new Error("image task result rejected");
        }
        const status = await result.json() as {
          task_status?: string;
          image_result?: { url?: unknown }[];
        };
        if (status.task_status === "SUCCESS") {
          value = status.image_result?.[0]?.url;
          break;
        }
        if (status.task_status !== "PROCESSING") throw new Error("image task failed");
        await new Promise((resolve) => setTimeout(resolve, ASYNC_POLL_INTERVAL_MS));
      }
    }
    if (typeof value !== "string" || value.length > 8192) throw new Error("missing image");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("invalid image URL");
    }
    // The caller uses the pinned-IP SSRF-safe downloader and verifies raster bytes.
    return { imageUrl: url.href, model: COVER_GENERATION_MODEL };
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      throw new ServiceUnavailableError("Cover generation timed out", 30_000);
    }
    throw new ServiceUnavailableError("Cover generation failed", 30_000);
  }
}
