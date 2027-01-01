/**
 * Image-pipeline public types (extracted from image-pipeline.ts; pure
 * declarations, no behavior).
 */

import { downloadImage } from "../../../../_shared/image-utils.ts";
import { createListingCover } from "../../../../api-v1-products/lib/listing-cover.ts";

// =============================================================================
// Types
// =============================================================================

export interface ImageSearchInput {
  name: string;
  city?: string;
  state?: string;
  post_type: "fridge" | "foodbank";
  max_results?: number;
}

export interface ImageCandidate {
  url: string;
  thumbnail?: string;
  title?: string;
  source?: string;
  width?: number;
  height?: number;
  /**
   * Set ONLY by the a1 scrape for og:image / twitter:image meta extracted
   * from the listing's own page. The image may be CDN-hosted, but its
   * selection by the listing's own page is provenance evidence; verify
   * must not re-derive the tie from the CDN host alone.
   */
  ownPageMeta?: boolean;
}

export interface ImageSearchResult {
  candidates: ImageCandidate[];
  query: string;
  total_found: number;
}

export interface ImageVerifyInput {
  image_url: string;
  listing_name: string;
  listing_address?: string;
  post_type: "fridge" | "foodbank";
  // Provenance: where the candidate came from, and the location's own web
  // presence. The gate is fail-closed — without a tie to THIS listing, no
  // vision score can place a photo. A real photo of a different, similar
  // facility must not pass. (Lead close criterion (b).)
  source_url?: string;
  source_domain?: string;
  listing_website?: string;
  host_company?: string;
  own_presence_urls?: string[];
  listing_lat?: number;
  listing_lng?: number;
  /**
   * True when the candidate was selected by the listing's own page
   * (a1 og:image / twitter:image meta). Set only from
   * ImageCandidate.ownPageMeta; a2/SERP candidates never carry it.
   */
  own_page_meta?: boolean;
}

/** Which signal established a provenance tie to THIS specific listing. */
export type ProvenanceBasis =
  | "listing_website"
  | "host_company"
  | "own_presence"
  | "maps_social_signage"
  | "exif_gps"
  | "none";

export interface ProvenanceVerdict {
  /** Whether the candidate is tied to THIS specific listing. */
  tie: boolean;
  /** Which signal established the tie ("none" when there is no tie). */
  basis: ProvenanceBasis;
  /** The candidate's source page domain, when known. */
  source_domain: string | null;
}

export interface ImageVerifyResult {
  pass: boolean;
  score: number;
  description: string;
  is_real_photo: boolean;
  /** Vision match AND provenance tie — a real photo of another facility is false. */
  matches_listing: boolean;
  model: string;
  provenance: ProvenanceVerdict;
  /** dHash (64-bit, hex) of the fetched bytes, when decodable. */
  perceptual_hash?: string;
  /** True when the stock/placeholder corpus hard-rejected the candidate. */
  stock_rejected?: boolean;
}

/** Test/ops seam, mirroring ImageSearchDeps in image-search.ts: production
 *  calls use the real SSRF-gated fetch; tests inject fixture bytes. */
export interface ImageVerifyDeps {
  beforeCloudRequest?: () => Promise<void>;
  fetchImage?: (
    url: string,
  ) => Promise<{ bytes: Uint8Array; format: "jpeg" | "png" | "webp" }>;
}

export interface EnrichListingInput {
  post_id: number;
}

/** Test/ops seams, mirroring ImageSearchDeps / ImageVerifyDeps: production
 *  calls use the SSRF-gated fetches; tests inject fixtures. */
export interface EnrichListingDeps {
  beforeCloudRequest?: () => Promise<void>;
  /** Bounded public readback of an already placed primary storage cover. */
  readPlacedCover?: typeof downloadImage;
  /** Existing cover provider seam; persistence always uses the versioned listing snapshot. */
  createCover?: typeof createListingCover;
  fetchImage?: (
    url: string,
  ) => Promise<{ bytes: Uint8Array; format: "jpeg" | "png" | "webp" }>;
  fetchHtml?: (url: string, validatedIp: string) => Promise<string | null>;
  /** Step-5 storage-bytes fetch (default: the SSRF-gated pinned fetch). */
  fetchBytes?: (
    url: string,
  ) => Promise<{ bytes: Uint8Array; contentType: string } | { error: string }>;
}

export interface EnrichListingResult {
  status: "placed" | "fell_through" | "skipped" | "failed";
  post_id: number;
  image_url?: string;
  provenance?: Record<string, unknown>;
  error?: string;
  attempts: number;
}
