/**
 * Image upload handlers — single and batch uploads.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import {
  AuthenticationError,
  PayloadTooLargeError,
  RateLimitError,
  ValidationError,
} from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { extractEXIF, getImageDimensions } from "../services/exif.ts";
import { compressImage, generateThumbnail } from "../../_shared/compression/index.ts";
import { analyzeImage } from "../services/ai.ts";
import type { AIData } from "../types/index.ts";
import { detectFormat, logUploadMetrics, stripImageMetadata } from "../../_shared/image-utils.ts";
import { captureImageHash } from "./hash-capture.ts";
import {
  checkRateLimit,
  isClientWritableBucket,
  scopedUploadPath,
  uploadImage,
} from "./storage.ts";
import type { BatchUploadResponse, ImageUploadResponse } from "../types/index.ts";

/**
 * Single image upload handler.
 * Uses ctx.supabase and ctx.userId from createAPIHandler auth.
 */
export async function handleUpload(ctx: HandlerContext): Promise<Response> {
  const startTime = Date.now();

  const formData = ctx.body instanceof FormData ? ctx.body : await ctx.request.formData();
  const file = formData.get("file") as File | null;
  const bucket = (formData.get("bucket") as string) || "food-images";
  const customPath = formData.get("path") as string | null;
  const generateThumb = formData.get("generateThumbnail") !== "false";
  const extractEXIFData = formData.get("extractEXIF") !== "false";
  const enableAI = formData.get("enableAI") === "true";

  if (!file) {
    throw new ValidationError("No file provided");
  }

  if (!isClientWritableBucket(bucket)) {
    throw new ValidationError(`Invalid bucket: ${bucket}`);
  }

  if (file.type && !file.type.startsWith("image/")) {
    throw new ValidationError("Only image uploads are accepted");
  }

  if (file.size > 10 * 1024 * 1024) {
    throw new PayloadTooLargeError(
      "File too large (max 10MB)",
      10 * 1024 * 1024,
    );
  }

  const { supabase, userId } = ctx;
  if (!userId) {
    throw new AuthenticationError("Authentication required to upload images");
  }

  const allowed = await checkRateLimit(userId, supabase);
  if (!allowed) {
    throw new RateLimitError("Maximum 100 uploads per day");
  }

  const imageData = new Uint8Array(await file.arrayBuffer());
  const originalSize = imageData.length;

  const exif = extractEXIFData ? await extractEXIF(imageData) : null;
  const dimensions = getImageDimensions(imageData);
  const compressed = await compressImage(imageData, 800);
  // Compression may be a no-op for small files (<100 KiB), and a future
  // provider may preserve metadata. Sanitize the bytes that are uploaded.
  const sanitizedBuffer = stripImageMetadata(compressed.buffer);

  let thumbnailBuffer: Uint8Array | null = null;
  if (generateThumb) {
    thumbnailBuffer = stripImageMetadata(await generateThumbnail(imageData, 300));
  }

  const format = detectFormat(sanitizedBuffer);
  const path = scopedUploadPath(userId, customPath, format);

  const { publicUrl, storage } = await uploadImage(
    supabase,
    bucket,
    path,
    sanitizedBuffer,
    `image/${format}`,
  );

  // Pre-publish blocklist capture (t_f96d93bf): hash the stored bytes, keyed
  // by public URL. Best-effort — never fails the upload.
  await captureImageHash(ctx, publicUrl, sanitizedBuffer);

  let thumbnailUrl: string | undefined;
  let thumbnailPath: string | undefined;
  if (thumbnailBuffer) {
    const thumbPath = `${path.replace(/\.[^./]+$/, "")}_thumb.jpg`;

    try {
      const thumbResult = await uploadImage(
        supabase,
        bucket,
        thumbPath,
        thumbnailBuffer,
        "image/jpeg",
      );
      thumbnailUrl = thumbResult.publicUrl;
      thumbnailPath = thumbPath;
    } catch (error) {
      logger.error(
        "Thumbnail upload failed",
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  let ai: AIData | null = null;
  if (enableAI) {
    try {
      ai = await analyzeImage(publicUrl);
    } catch (error) {
      logger.error(
        "AI analysis failed",
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  const processingTime = Date.now() - startTime;

  const response: ImageUploadResponse = {
    success: true,
    data: {
      url: publicUrl,
      path,
      thumbnailUrl,
      thumbnailPath,
    },
    metadata: {
      originalSize,
      finalSize: sanitizedBuffer.length,
      savedBytes: originalSize > sanitizedBuffer.length ? originalSize - sanitizedBuffer.length : 0,
      savedPercent: originalSize > 0
        ? Math.round(((originalSize - sanitizedBuffer.length) / originalSize) * 100)
        : 0,
      format,
      dimensions: dimensions || undefined,
      exif: exif || undefined,
      ai: ai || undefined,
      processingTime,
      compressionMethod: compressed.method,
      storage,
    },
  };

  await logUploadMetrics(supabase, {
    userId,
    bucket,
    path,
    originalSize,
    compressedSize: sanitizedBuffer.length,
    savedBytes: originalSize > sanitizedBuffer.length ? originalSize - sanitizedBuffer.length : 0,
    compressionMethod: compressed.method,
    processingTime,
    storage,
  });

  return ok(response, ctx);
}

/**
 * Batch image upload handler.
 */
export async function handleBatchUpload(
  ctx: HandlerContext,
): Promise<Response> {
  const startTime = Date.now();

  const formData = ctx.body instanceof FormData ? ctx.body : await ctx.request.formData();
  const bucket = (formData.get("bucket") as string) || "food-images";

  const files: File[] = [];
  for (const [key, value] of formData.entries()) {
    if (key.startsWith("file") && value instanceof File) {
      files.push(value);
    }
  }

  const MAX_BATCH_SIZE = 20;
  const MAX_BATCH_BYTES = 25 * 1024 * 1024;

  if (!ctx.userId) {
    throw new AuthenticationError("Authentication required to upload images");
  }

  if (!isClientWritableBucket(bucket)) {
    throw new ValidationError(`Invalid bucket: ${bucket}`);
  }

  if (files.length === 0) {
    throw new ValidationError("No files provided");
  }

  if (files.length > MAX_BATCH_SIZE) {
    throw new ValidationError(
      `Too many files. Maximum ${MAX_BATCH_SIZE} files per batch upload`,
    );
  }

  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_BATCH_BYTES) {
    throw new PayloadTooLargeError(
      "Batch too large (max 25MB total)",
      MAX_BATCH_BYTES,
    );
  }

  const results: ImageUploadResponse[] = [];
  let succeeded = 0;
  let failed = 0;
  let totalSavedBytes = 0;

  for (const file of files) {
    try {
      const singleForm = new FormData();
      singleForm.append("file", file);
      singleForm.append("bucket", bucket);

      const mockReq = new Request(ctx.request.url, {
        method: "POST",
        headers: ctx.request.headers,
        body: singleForm,
      });

      // The body must be replaced too: `handleUpload` reads `ctx.body` (the
      // parsed FormData) and a spread of the batch context would hand it the
      // whole batch on every iteration.
      const subCtx: HandlerContext = { ...ctx, request: mockReq, body: singleForm };
      const result = await handleUpload(subCtx);
      const raw = await result.clone().json() as
        | ImageUploadResponse
        | { data?: ImageUploadResponse };
      const data = ("metadata" in raw ? raw : raw.data) as ImageUploadResponse;

      results.push(data);
      succeeded++;
      totalSavedBytes += data.metadata?.savedBytes ?? 0;
    } catch (error) {
      failed++;
      logger.error(
        "Batch upload error",
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  const response: BatchUploadResponse = {
    success: failed === 0,
    results,
    summary: {
      total: files.length,
      succeeded,
      failed,
      totalSavedBytes,
      processingTime: Date.now() - startTime,
    },
  };

  return ok(response, ctx);
}
