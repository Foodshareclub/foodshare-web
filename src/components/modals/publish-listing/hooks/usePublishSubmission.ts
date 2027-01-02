"use client";

import { imageAPI } from "@/api/imageAPI";
import { createProduct, updateProduct } from "@/app/actions/products";
import { STORAGE_BUCKETS } from "@/constants/storage";
import type { Coordinates } from "@/store/zustand/useUIStore";
import type { InitialProductStateType } from "@/types/product.types";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { useListingForm } from "./useListingForm";
import type { ImageItem } from "../types";
import { buildFinalImageUrls } from "../utils";

interface UsePublishSubmissionOptions {
  form: ReturnType<typeof useListingForm>;
  images: ImageItem[];
  product?: InitialProductStateType;
  productId: number;
  userId?: string;
  isAuthLoading: boolean;
  userLocation: Coordinates | null;
  resolvedCoordinates: { latitude: number; longitude: number } | null;
  formRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  setOpenEdit?: (value: boolean) => void;
}

export function usePublishSubmission({
  form,
  images,
  product,
  productId,
  userId,
  isAuthLoading,
  userLocation,
  resolvedCoordinates,
  formRef,
  onClose,
  setOpenEdit,
}: UsePublishSubmissionOptions) {
  const router = useRouter();

  const [isLoading, setIsLoading] = useState(false);
  const [publishState, setPublishState] = useState<
    "idle" | "loading" | "success"
  >("idle");
  const [shakeError, setShakeError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);

  const existingImageUrls = images
    .filter((img) => img.isExisting)
    .map((img) => img.url);

  const productObj: Partial<InitialProductStateType> = (() => {
    const obj: Partial<InitialProductStateType> = {
      images: existingImageUrls,
      post_type: form.formData.category,
      post_name: form.formData.title,
      post_description: form.formData.description,
      available_hours: form.formData.time,
      post_stripped_address: form.formData.address,
      transportation: form.formData.metroStation,
      condition: form.formData.condition || "",
      profile_id: userId,
      location: userLocation
        ? `SRID=4326;POINT(${userLocation.longitude} ${userLocation.latitude})`
        : undefined,
    };

    if (product && images[0]?.isExisting) {
      obj.images =
        product.images?.length > 0 ? product.images : existingImageUrls;
    }

    return obj;
  })();

  async function publishHandler() {
    form.touchAll();

    if (!form.isFormValid || images.length === 0) {
      setShakeError(true);
      setTimeout(() => setShakeError(false), 500);
      formRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    setError(null);
    setUploadProgress(null);

    if (isAuthLoading) {
      setError("Checking authentication... Please try again in a moment.");
      setShakeError(true);
      setTimeout(() => setShakeError(false), 500);
      return;
    }

    if (!userId) {
      setError("Please sign in to publish a listing");
      setShakeError(true);
      setTimeout(() => setShakeError(false), 500);
      return;
    }

    if (!navigator.onLine) {
      setError(
        "No internet connection. Please check your network and try again.",
      );
      setShakeError(true);
      setTimeout(() => setShakeError(false), 500);
      return;
    }

    setIsLoading(true);
    setPublishState("loading");

    try {
      const imagesToUpload = images.filter(
        (image) => image.file && image.filePath,
      );
      const uploadedUrls: string[] = [];

      if (imagesToUpload.length > 0) {
        setUploadProgress(`Uploading ${imagesToUpload.length} image(s)...`);

        const filesToUpload = imagesToUpload.flatMap((img) =>
          img.file ? [img.file] : [],
        );
        const batchResult = await imageAPI.uploadBatch(
          filesToUpload,
          { bucket: STORAGE_BUCKETS.POSTS },
          (completed, total) => {
            setUploadProgress(`Uploading ${completed}/${total} image(s)...`);
          },
        );

        if (batchResult.error) {
          throw batchResult.error;
        }

        const { results, summary } = batchResult.data;

        if (summary.failed > 0 && summary.succeeded === 0) {
          throw new Error("Failed to upload images. Please try again.");
        }
        if (summary.failed > 0) {
          throw new Error(
            `Failed to upload ${summary.failed} image(s). Please try again.`,
          );
        }

        for (const result of results) {
          uploadedUrls.push(result.data.url);
        }
      }

      // Persist in on-screen order: slot 0 is the cover, so a replaced or
      // dragged-to-front image must keep its position through the save.
      productObj.images = buildFinalImageUrls(images, uploadedUrls);
      setUploadProgress("Saving listing...");

      const formData = new FormData();
      formData.set("post_name", (productObj.post_name || "").trim());
      formData.set(
        "post_description",
        (productObj.post_description || "").trim(),
      );
      formData.set("post_type", productObj.post_type || "");
      formData.set(
        "post_address",
        (productObj.post_stripped_address || "").trim(),
      );
      if (productObj.available_hours)
        formData.set("available_hours", productObj.available_hours);
      if (productObj.transportation)
        formData.set("transportation", productObj.transportation);
      if (productObj.condition) formData.set("condition", productObj.condition);
      if (productObj.images)
        formData.set("images", JSON.stringify(productObj.images));
      if (productObj.profile_id)
        formData.set("profile_id", productObj.profile_id);
      if (resolvedCoordinates) {
        formData.set("latitude", resolvedCoordinates.latitude.toString());
        formData.set("longitude", resolvedCoordinates.longitude.toString());
      }

      if (product) {
        if (!product.version) {
          throw new Error("Please refresh this listing before editing it.");
        }
        formData.set("version", String(product.version));
        formData.set("is_active", "true");
      }
      const result = product
        ? await updateProduct(productId, formData)
        : await createProduct(formData);
      if (!product && result.success) form.clearDraft();

      if (!result.success) {
        throw new Error(result.error?.message || "Failed to save listing");
      }

      setUploadProgress(null);
      router.refresh();
      setPublishState("success");
      await new Promise((resolve) => setTimeout(resolve, 1500));
      onClose();
      setOpenEdit?.(false);
    } catch (err) {
      console.error("[PublishListing] Error:", err);
      const message =
        err instanceof Error
          ? err.message.includes("sign") || err.message.includes("auth")
            ? "Session expired. Please sign in again."
            : err.message
          : "Failed to publish listing";
      setError(message);
      setUploadProgress(null);
      setPublishState("idle");
    } finally {
      setIsLoading(false);
    }
  }

  const onDialogOpenChange = (open: boolean) => {
    if (!open) {
      if (publishState === "loading") {
        if (
          confirm(
            "Publishing involves uploading images. Closing now may result in incomplete data. Are you sure?",
          )
        ) {
          onClose();
          setOpenEdit?.(false);
        }
      } else {
        onClose();
        setOpenEdit?.(false);
      }
    }
  };

  const dismissError = () => setError(null);

  return {
    isLoading,
    publishState,
    shakeError,
    error,
    uploadProgress,
    setPublishState,
    setShakeError,
    setError,
    setUploadProgress,
    dismissError,
    publishHandler,
    onDialogOpenChange,
  };
}
