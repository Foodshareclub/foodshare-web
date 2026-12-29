import { ServerError } from "./errors.ts";
import { getSecret } from "./vault.ts";

export async function generateHuggingFaceImage(
  inputs: string,
  model?: string,
  beforeCloudRequest?: () => Promise<void>,
): Promise<Blob> {
  const hfToken = (await getSecret("HUGGINGFACE_ACCESS_TOKEN")) ||
    Deno.env.get("HUGGINGFACE_ACCESS_TOKEN");
  if (!hfToken) throw new ServerError("Missing HUGGINGFACE_ACCESS_TOKEN");
  const { InferenceClient } = await import("@huggingface/inference");
  const hf = new InferenceClient(hfToken);
  await beforeCloudRequest?.();
  const result = await hf.textToImage({
    provider: "fal-ai",
    model: model || "black-forest-labs/FLUX.1-schnell",
    inputs: inputs,
    parameters: { width: 768, height: 768, num_inference_steps: 4 },
  }, { signal: AbortSignal.timeout(45_000) });
  return result;
}
