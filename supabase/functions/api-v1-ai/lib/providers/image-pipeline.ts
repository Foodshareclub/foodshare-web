/**
 * Image Pipeline Provider — real-photograph crawl + verify for fridge/foodbank listings.
 *
 * Two tasks:
 *   imageSearch  — SERP API (Google Images) crawl by listing name + location
 *   imageVerify  — AI vision (OpenAI GPT-4V / Gemini) verification of candidates
 *
 * Design: idempotent, rate-limited, cached, provenance-tracked.
 * Services: SERPAPI_API_KEY, OPENAI_API_KEY (or GEMINI_API_KEY fallback).
 * All credential access via getSecret (vault-first, env fallback). Fingerprint-only on records.
 *
 * Thin facade: implementation lives in ./image-pipeline/ (types, search,
 * stock-dedup, provenance, ssrf-fetch, vision, verify, a1-scrape, enrich).
 * Public surface unchanged.
 *
 * @module api-v1-ai/lib/providers/image-pipeline
 */

export { imageSearch } from "./image-pipeline/search.ts";
export { imageVerify } from "./image-pipeline/verify.ts";
export { a1Scrape } from "./image-pipeline/a1-scrape.ts";
export { enrichListing } from "./image-pipeline/enrich.ts";
export { perceptualHashHex } from "../../../_shared/perceptual-hash.ts";
export type {
  EnrichListingDeps,
  EnrichListingInput,
  EnrichListingResult,
  ImageCandidate,
  ImageSearchInput,
  ImageSearchResult,
  ImageVerifyDeps,
  ImageVerifyInput,
  ImageVerifyResult,
  ProvenanceBasis,
  ProvenanceVerdict,
} from "./image-pipeline/types.ts";
