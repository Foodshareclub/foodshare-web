import { getSecretSync } from "../vault.ts";
/**
 * Shared Image Compression Service
 * Used by api-v1-images
 *
 * Implements TinyPNG/Cloudinary race with circuit breaker
 */

export interface CompressResult {
  buffer: Uint8Array;
  method: string;
  service: string;
  originalSize: number;
  compressedSize: number;
  savedPercent: number;
}

interface CircuitState {
  failures: number;
  lastFailure: number;
  isOpen: boolean;
}

const circuits = new Map<string, CircuitState>();
const CIRCUIT_THRESHOLD = 3;
const CIRCUIT_TIMEOUT = 60000;
/** Upper bound for one compression-provider network call. */
const PROVIDER_TIMEOUT_MS = 30000;

function checkCircuit(service: string): boolean {
  const circuit = circuits.get(service);
  if (!circuit || !circuit.isOpen) return true;

  if (Date.now() - circuit.lastFailure > CIRCUIT_TIMEOUT) {
    circuits.set(service, { failures: 0, lastFailure: 0, isOpen: false });
    return true;
  }

  return false;
}

function recordFailure(service: string) {
  const circuit = circuits.get(service) ||
    { failures: 0, lastFailure: 0, isOpen: false };
  circuit.failures++;
  circuit.lastFailure = Date.now();

  if (circuit.failures >= CIRCUIT_THRESHOLD) {
    circuit.isOpen = true;
  }

  circuits.set(service, circuit);
}

function recordSuccess(service: string) {
  circuits.set(service, { failures: 0, lastFailure: 0, isOpen: false });
}

async function compressWithTinyPNG(
  imageData: Uint8Array,
  targetWidth: number = 800,
): Promise<CompressResult> {
  const apiKey = getSecretSync("TINYPNG_API_KEY");
  if (!apiKey) throw new Error("TINYPNG_API_KEY not set");

  const authHeader = "Basic " + btoa(`api:${apiKey}`);

  const compressResponse = await fetch("https://api.tinify.com/shrink", {
    method: "POST",
    headers: { Authorization: authHeader },
    body: imageData as any,
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });

  if (!compressResponse.ok) {
    throw new Error(`TinyPNG failed: ${compressResponse.status}`);
  }

  const result = await compressResponse.json();
  const compressedUrl = result.output.url;

  const resizeResponse = await fetch(compressedUrl, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      resize: { method: "fit", width: targetWidth },
    }),
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });

  if (!resizeResponse.ok) {
    throw new Error(`TinyPNG resize failed: ${resizeResponse.status}`);
  }

  const buffer = new Uint8Array(await resizeResponse.arrayBuffer());

  return {
    buffer,
    method: "tinypng",
    service: "tinypng",
    originalSize: imageData.length,
    compressedSize: buffer.length,
    savedPercent: Math.round(
      ((imageData.length - buffer.length) / imageData.length) * 100,
    ),
  };
}

async function compressWithCloudinary(
  imageData: Uint8Array,
  targetWidth: number = 800,
): Promise<CompressResult> {
  const cloudName = getSecretSync("CLOUDINARY_CLOUD_NAME");
  const apiKey = getSecretSync("CLOUDINARY_API_KEY");
  const apiSecret = getSecretSync("CLOUDINARY_API_SECRET");

  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error("Cloudinary credentials not set");
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `temp_${crypto.randomUUID()}`;

  const formData = new FormData();
  formData.append("file", new Blob([imageData as any]));
  formData.append("upload_preset", "ml_default");
  formData.append("public_id", publicId);
  formData.append("timestamp", timestamp.toString());
  formData.append("api_key", apiKey);

  const uploadUrl = `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`;
  const uploadResponse = await fetch(uploadUrl, {
    method: "POST",
    body: formData,
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });

  if (!uploadResponse.ok) {
    throw new Error(`Cloudinary upload failed: ${uploadResponse.status}`);
  }

  const uploadResult = await uploadResponse.json();
  const transformedUrl = uploadResult.secure_url.replace(
    "/upload/",
    `/upload/w_${targetWidth},c_fit,q_auto,f_auto/`,
  );

  const imageResponse = await fetch(transformedUrl, {
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!imageResponse.ok) {
    throw new Error(`Cloudinary transform failed: ${imageResponse.status}`);
  }

  const buffer = new Uint8Array(await imageResponse.arrayBuffer());

  return {
    buffer,
    method: "cloudinary",
    service: "cloudinary",
    originalSize: imageData.length,
    compressedSize: buffer.length,
    savedPercent: Math.round(
      ((imageData.length - buffer.length) / imageData.length) * 100,
    ),
  };
}

export async function compressImage(
  imageData: Uint8Array,
  targetWidth: number = 800,
): Promise<CompressResult> {
  const originalSize = imageData.length;

  // Skip if already small
  if (originalSize < 100 * 1024) {
    return {
      buffer: imageData,
      method: "none",
      service: "none",
      originalSize,
      compressedSize: originalSize,
      savedPercent: 0,
    };
  }

  const tinyPNGAvailable = checkCircuit("tinypng");
  const cloudinaryAvailable = checkCircuit("cloudinary");

  if (!tinyPNGAvailable && !cloudinaryAvailable) {
    throw new Error("All compression services unavailable");
  }

  // Try both compression services; the first to SUCCEED wins.
  const promises: Promise<CompressResult>[] = [];

  if (tinyPNGAvailable) {
    promises.push(
      compressWithTinyPNG(imageData, targetWidth)
        .then((result) => {
          recordSuccess("tinypng");
          return result;
        })
        .catch((error) => {
          recordFailure("tinypng");
          throw error;
        }),
    );
  }

  if (cloudinaryAvailable) {
    promises.push(
      compressWithCloudinary(imageData, targetWidth)
        .then((result) => {
          recordSuccess("cloudinary");
          return result;
        })
        .catch((error) => {
          recordFailure("cloudinary");
          throw error;
        }),
    );
  }

  // Promise.any, not Promise.race: an unprovisioned provider (missing
  // credentials) rejects synchronously, and Promise.race would let that fast
  // rejection sink the upload before a healthy provider (TinyPNG) finishes its
  // network round-trip — 500-ing every upload >= 100 KiB while Cloudinary was
  // unconfigured. Promise.any tolerates individual rejections and resolves with
  // the first success; it rejects (AggregateError) only when every provider
  // fails.
  try {
    return await Promise.any(promises);
  } catch (error) {
    // Keep every provider's reason in the message. Logs and alerts only keep
    // `message`, so a bare AggregateError would reduce a real outage to
    // "All promises were rejected" and hide which provider failed and why.
    if (error instanceof AggregateError) {
      const reasons = error.errors.map((reason) =>
        reason instanceof Error ? reason.message : String(reason)
      );
      throw new Error(`All compression services failed: ${reasons.join("; ")}`, { cause: error });
    }
    throw error;
  }
}

export async function generateThumbnail(
  imageData: Uint8Array,
  maxWidth: number = 300,
): Promise<Uint8Array> {
  const result = await compressImage(imageData, maxWidth);
  return result.buffer;
}
