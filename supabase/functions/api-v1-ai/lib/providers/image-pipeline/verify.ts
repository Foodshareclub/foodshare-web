/**
 * imageVerify — AI vision verification (OpenAI GPT-4V, Gemini fallback) with
 * size guard, stock dedup, provenance gate and caching (extracted from
 * image-pipeline.ts; behavior-preserving).
 */

import { EnrichCloudBudgetExhausted } from "../../../../_shared/ai-budget.ts";
import { ServerError, ValidationError } from "../../../../_shared/errors.ts";
import { logger } from "../../../../_shared/logger.ts";
import { perceptualHashHex } from "../../../../_shared/perceptual-hash.ts";
import { getActivePrompt } from "../../../../_shared/prompts/registry.ts";
import { getSecret } from "../../../../_shared/vault.ts";
import { Buffer } from "node:buffer";
import {
  getGeminiVisionModel,
  getLocalAiApiKey,
  getLocalAiBaseUrl,
  getLocalAiModel,
} from "../../config.ts";
import { getCachedResult, setCachedResult } from "../../cache.ts";
import { domainOf, evaluateProvenance, exifGpsCoordinates } from "./provenance.ts";
import { fetchVerifiedImage } from "./ssrf-fetch.ts";
import { matchesStockCorpus, STOCK_HAMMING_THRESHOLD } from "./stock-dedup.ts";
import { type ImageVerifyDeps, type ImageVerifyInput, type ImageVerifyResult } from "./types.ts";
import { verifyWithGemini, verifyWithOpenAI, type VisionAnswers } from "./vision.ts";

// Prompt bytes come from the versioned registry (t_2097cb84); {name},
// {type} and {address} are interpolated by the call site below.
const VERIFY_PROMPT = getActivePrompt("facility-photo-verify").content;

// Below this floor the bytes cannot be a usable photograph; the verify
// verdict fails closed rather than asking vision to opine on an icon.
const MIN_IMAGE_BYTES = 5_000;

/** FNV-1a 64-bit over a string — deterministic cache-key digest without a
 *  crypto API dependency (the estate's declared Deno surface has none). */
function fnv1a64(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

export async function imageVerify(
  input: ImageVerifyInput,
  // deno-lint-ignore no-explicit-any
  supabase: any,
  deps: ImageVerifyDeps = {},
): Promise<ImageVerifyResult> {
  if (!input.image_url?.trim()) throw new ValidationError("image_url is required");
  if (!input.listing_name?.trim()) throw new ValidationError("listing_name is required");

  // Cache — the key covers the image AND the listing provenance inputs, so a
  // verdict for one listing can never be inherited by another.
  // The estate's generateCacheKey truncates base64 to 64 chars (~48 JSON
  // bytes); with this long input the cut lands inside the image URL and the
  // provenance params (serialized after "inputs") never enter the key — two
  // listings on the same host would share a verdict. Digest the full
  // provenance envelope instead (cache key, not a security boundary).
  const cacheKey = "vfy-" + fnv1a64(JSON.stringify({
    url: input.image_url,
    name: input.listing_name,
    type: input.post_type,
    s: input.source_url,
    sd: input.source_domain,
    lw: input.listing_website,
    hc: input.host_company,
    op: input.own_presence_urls,
    lat: input.listing_lat,
    lng: input.listing_lng,
  }));
  const cached = await getCachedResult(cacheKey, supabase);
  if (cached) return cached.result as ImageVerifyResult;

  // 1. Fetch the image bytes through the SSRF gate — before any vision quota
  //    is spent. The same bytes serve the dHash dedup, the EXIF signal, and
  //    the Gemini inline_data. (Close criterion (d): the provider receives
  //    bytes we fetched, not a URL it is asked to trust.)
  const doFetchImage = deps.fetchImage ?? fetchVerifiedImage;
  const { bytes, format } = await doFetchImage(input.image_url.trim());
  if (bytes.byteLength < MIN_IMAGE_BYTES) {
    const small: ImageVerifyResult = {
      pass: false,
      score: 0,
      description: `Image is ${(bytes.byteLength / 1024).toFixed(1)}KB — below the ` +
        `${MIN_IMAGE_BYTES / 1024}KB floor; not verifiable as a photograph.`,
      is_real_photo: false,
      matches_listing: false,
      model: "size-guard",
      provenance: {
        tie: false,
        basis: "none",
        source_domain: domainOf(input.source_domain ?? input.source_url),
      },
    };
    await setCachedResult(cacheKey, small, supabase);
    return small;
  }

  // 2. Stock/placeholder dedup — a HARD reject before any vision spend. A
  //    dHash within threshold of a known estate placeholder means the bytes
  //    are not a photograph of this location, whatever the vision model
  //    would have said. (Architect addendum.)
  const dhash = await perceptualHashHex(bytes);
  if (dhash !== null && matchesStockCorpus(dhash)) {
    const stockResult: ImageVerifyResult = {
      pass: false,
      score: 0,
      description: `Rejected by perceptual-hash stock/placeholder dedup before vision: ` +
        `dHash ${dhash} is within ${STOCK_HAMMING_THRESHOLD} bits of a known ` +
        "estate placeholder asset.",
      is_real_photo: false,
      matches_listing: false,
      model: "stock-dedup",
      provenance: {
        tie: false,
        basis: "none",
        source_domain: domainOf(input.source_domain ?? input.source_url),
      },
      perceptual_hash: dhash,
      stock_rejected: true,
    };
    await setCachedResult(cacheKey, stockResult, supabase);
    logger.info("imageVerify: stock/placeholder dedup reject", {
      url: input.image_url.slice(0, 80),
      name: input.listing_name.slice(0, 60),
      dhash,
    });
    return stockResult;
  }

  // 3. Prefer Studio vision before reserving cloud quota.
  const prompt = VERIFY_PROMPT
    .replace("{name}", input.listing_name.slice(0, 200))
    .replace("{type}", input.post_type === "fridge" ? "community fridge" : "food bank")
    .replace("{address}", (input.listing_address || "unknown").slice(0, 200));

  const studioUrl = getLocalAiBaseUrl();
  const studioKey = getLocalAiApiKey();
  const studioModel = getLocalAiModel();
  let answers: VisionAnswers | undefined;
  let model = studioModel;
  if (studioUrl && studioKey && studioModel) {
    try {
      const imageData = `data:image/${format};base64,${Buffer.from(bytes).toString("base64")}`;
      answers = await verifyWithOpenAI(imageData, prompt, studioKey, {
        url: `${studioUrl}/chat/completions`,
        model: studioModel,
      });
    } catch {
      logger.warn("imageVerify: Studio vision unavailable");
    }
  }

  if (!answers) {
    const openaiKey = (await getSecret("OPENAI_API_KEY")) || Deno.env.get("OPENAI_API_KEY");
    const geminiKey = (await getSecret("GEMINI_API_KEY")) || Deno.env.get("GEMINI_API_KEY");
    if (openaiKey) {
      try {
        await deps.beforeCloudRequest?.();
        answers = await verifyWithOpenAI(input.image_url.trim(), prompt, openaiKey);
        model = "gpt-4o";
      } catch (err) {
        if (err instanceof EnrichCloudBudgetExhausted || !geminiKey) throw err;
        logger.warn("imageVerify: OpenAI failed, falling back to Gemini", {
          error: String(err).slice(0, 200),
        });
        await deps.beforeCloudRequest?.();
        answers = await verifyWithGemini(bytes, format, prompt, geminiKey);
        model = getGeminiVisionModel();
      }
    } else {
      if (!geminiKey) throw new ServerError("imageVerify: no vision key configured");
      await deps.beforeCloudRequest?.();
      answers = await verifyWithGemini(bytes, format, prompt, geminiKey);
      model = getGeminiVisionModel();
    }
  }

  // 4. Provenance — the candidate must tie to THIS specific listing. A real
  //    photo of a different, merely similar facility fails here even with a
  //    perfect vision score. (Close criteria (a) + (b).)
  const provenance = evaluateProvenance(
    input,
    answers.signage_matches_name,
    exifGpsCoordinates(bytes),
  );
  const matchesListing = answers.matches_listing && provenance.tie;
  const result: ImageVerifyResult = {
    pass: answers.score > 0.7 && answers.is_real_photo && matchesListing,
    score: answers.score,
    description: answers.description,
    is_real_photo: answers.is_real_photo,
    matches_listing: matchesListing,
    model,
    provenance,
    ...(dhash !== null ? { perceptual_hash: dhash } : {}),
  };

  // 5. Cache for 7 days (verification is stable for a given image+listing).
  await setCachedResult(cacheKey, result, supabase);

  logger.info("imageVerify complete", {
    url: input.image_url.slice(0, 80),
    pass: result.pass,
    score: result.score,
    model,
    provenanceBasis: provenance.basis,
  });
  return result;
}
