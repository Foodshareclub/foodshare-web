import { coverSearchContext } from "./cover-search-context.ts";
import { generateHuggingFaceImage } from "./huggingface-image.ts";
import { isAiCoverGenerationEnabled, type KillSwitchCheck } from "./ai-kill-switch.ts";
import { ServerError, ServiceUnavailableError } from "./errors.ts";
import { getActivePrompt } from "./prompts/registry.ts";

/**
 * Structured, length-bounded generation prompt. The listing text enters only
 * through `coverSearchContext` (contact-stripped, per-field 1200-char cap,
 * JSON-delimited) — never raw-interpolated — and the template tells the model
 * the payload is untrusted subject data. Prompt bytes come from the versioned
 * registry (t_2097cb84).
 */
export function buildGenerationPrompt(
  input: { title: string; description: string; postType: string; images?: string[] },
): string {
  const context = coverSearchContext({
    title: input.title,
    description: input.description,
    postType: input.postType,
  });
  return getActivePrompt("listing-cover-hf").content.replace("{context}", context);
}

export async function generateCoverImage(
  input: Parameters<typeof buildGenerationPrompt>[0],
  options: { killSwitchCheck?: KillSwitchCheck; beforeCloudRequest?: () => Promise<void> } = {},
): Promise<Uint8Array> {
  // Kill switch (t_e1ef9266): same flag as the Z.ai path — both primitives
  // are "AI cover generation". Fail-closed; tier-2 callers fall back to the
  // title-card floor.
  if (!(await isAiCoverGenerationEnabled(options.killSwitchCheck))) {
    throw new ServiceUnavailableError("AI cover generation is disabled by feature flag");
  }
  const result = await generateHuggingFaceImage(
    buildGenerationPrompt(input),
    undefined,
    options.beforeCloudRequest,
  );
  if (!(result instanceof Blob) || !(result.type || "image/jpeg").startsWith("image/")) {
    throw new ServerError("Cover generation returned no image");
  }
  return new Uint8Array(await result.arrayBuffer());
}
