/**
 * SSRF-gated image fetch primitives: static validation + DNS pinning,
 * magic-byte format detection, and the step-5 bytes fetch with content-type
 * and size floors (extracted from image-pipeline.ts; behavior-preserving).
 */

import { ServerError, ValidationError } from "../../../../_shared/errors.ts";
import { fetchPinned, resolveAndValidateUrl } from "../../../../_shared/url-validation.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// =============================================================================
// SSRF-gated image fetch (bytes in, pinned to the validated address)
// =============================================================================

function detectImageFormat(bytes: Uint8Array): "jpeg" | "png" | "webp" | null {
  if (
    bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) return "jpeg";
  if (
    bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 &&
    bytes[2] === 0x4e && bytes[3] === 0x47
  ) return "png";
  if (
    bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 &&
    bytes[2] === 0x46 && bytes[3] === 0x46
  ) return "webp";
  return null;
}

/**
 * Fetch an image through the SSRF gate: static validation, DNS resolution
 * with every resolved address checked public, then a fetch pinned to the
 * validated IP (no re-resolution, no redirect following). The validated
 * address is the address that is contacted — the rebinding window is closed
 * because the connection never re-resolves.
 */
export async function fetchVerifiedImage(
  url: string,
): Promise<{ bytes: Uint8Array; format: "jpeg" | "png" | "webp" }> {
  const validation = await resolveAndValidateUrl(url, { allowHttp: true });
  if (!validation.valid) {
    throw new ValidationError(`Image URL rejected: ${validation.reason}`);
  }
  if (!validation.resolvedIps?.length || !validation.pinnedUrl) {
    throw new ServerError("Image host did not resolve to a public address");
  }
  let resp: Response;
  try {
    // ORIGINAL url for SNI/cert + Host (fetchPinned arg-1 contract); the
    // validated IP pins the connection (arg 2 — no DNS inside the fetch).
    // Passing the IP-literal pinnedUrl here would set SNI=IP and fail
    // certificate validation on https hosts.
    resp = await fetchPinned(url, validation.resolvedIps[0], {
      timeout: 20_000,
    });
  } catch (err) {
    throw new ServerError(`Image fetch failed: ${String(err).slice(0, 120)}`);
  }
  if (resp.status !== 200) {
    throw new ServerError(`Image fetch returned HTTP ${resp.status}`);
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new ServerError("Image exceeds the 10MB verification limit");
  }
  const format = detectImageFormat(bytes);
  if (!format) {
    throw new ServerError("Fetched bytes are not a recognizable image");
  }
  return { bytes, format };
}

/** Step-5 fetch (production): SSRF gate + pinned fetch + content-type and
 *  size floors. Returns the bytes, or the fail-closed reason. */
export async function fetchVerifiedImageBytes(
  url: string,
): Promise<{ bytes: Uint8Array; contentType: string } | { error: string }> {
  let validation;
  try {
    validation = await resolveAndValidateUrl(url, { allowHttp: true });
  } catch (err) {
    return { error: String(err).slice(0, 100) };
  }
  if (!validation.valid) return { error: `URL rejected (${validation.reason})` };
  // Fail-closed: no validated IP → refuse (never fall back to the unpinned
  // URL, which would re-resolve the hostname and reopen the rebind window).
  if (!validation.resolvedIps || validation.resolvedIps.length === 0) {
    return { error: "no validated IP (fail-closed)" };
  }
  let resp: Response;
  try {
    // Resolve-pinned fetch: ORIGINAL url (SNI/cert + Host correct), DNS pinned.
    resp = await fetchPinned(url, validation.resolvedIps[0], { timeout: 20_000 });
  } catch (err) {
    return { error: String(err).slice(0, 100) };
  }
  if (!resp.ok) return { error: `HTTP ${resp.status}` };
  const contentType = resp.headers.get("content-type") || "image/jpeg";
  if (!contentType.startsWith("image/")) {
    return { error: `not an image (${contentType})` };
  }
  const buf = await resp.arrayBuffer();
  if (buf.byteLength < 5_000) return { error: "image too small" };
  return { bytes: new Uint8Array(buf), contentType };
}
