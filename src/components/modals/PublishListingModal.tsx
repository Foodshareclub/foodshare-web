"use client";

import DeleteCardModal from "@/components/modals/DeleteCardModal";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { useUIStore } from "@/store/zustand/useUIStore";
import { useTranslations } from "next-intl";
import React, { useRef, useState, useEffect } from "react";
import { AriaAnnouncer, ImageLightbox, ProgressBar } from "./publish-listing/components";
import { PublishListingHeader } from "./publish-listing/components/PublishListingHeader";
import { PublishListingToolbar } from "./publish-listing/components/PublishListingToolbar";
import { PublishSuccessView } from "./publish-listing/components/PublishSuccessView";
import { MAX_DESCRIPTION_LENGTH, categoryConfig } from "./publish-listing/constants";
import {
  useImageUpload,
  useListingForm,
  useUndoRedo,
  usePublishLocation,
  usePublishSubmission,
} from "./publish-listing/hooks";
import { BasicDetailsStep } from "./publish-listing/steps/BasicDetailsStep";
import { LocationPickupStep } from "./publish-listing/steps/LocationPickupStep";
import { MediaUploadStep } from "./publish-listing/steps/MediaUploadStep";
import { PublishListingFooter } from "./publish-listing/steps/PublishListingFooter";
import type { PublishListingModalType } from "./publish-listing/types";

/**
 * PublishListingModal Component
 * Modal for creating and editing product listings
 * Refactored into modular step components for high maintainability
 */
function PublishListingModal({ product, isOpen, onClose, setOpenEdit, value }: PublishListingModalType) {
  const _t = useTranslations();
  const formRef = useRef<HTMLDivElement>(null);

  const { user, isLoading: isAuthLoading } = useAuth();
  const id = user?.id;
  const { userLocation } = useUIStore();
  const productId = product?.id || 0;

  const location = usePublishLocation({
    isOpen,
    userId: id,
    product,
    userLocation,
  });

  const {
    images,
    imageError,
    isCompressing,
    isDragOver,
    draggedImageId,
    inputFileRef,
    removeImage,
    replaceCover,
    handleChangeFile,
    handleDrop,
    handleDragOver,
    handleDragLeave,
    onFileInputClick,
    handleImageDragStart,
    handleImageDragOver,
    handleImageDragEnd,
    initializeFromProduct,
    clearImages,
  } = useImageUpload({
    onImageAdded: () => form.setTouched((prev) => ({ ...prev, image: true })),
  });

  const form = useListingForm({
    isOpen,
    initialCategory: value || "",
    imageCount: images.length,
    userAddress: location.userSavedAddress,
  });

  const undoRedo = useUndoRedo({
    title: form.formData.title,
    description: form.formData.description,
    onUndo: (state) => {
      form.setTitle(state.title);
      form.setDescription(state.description);
    },
    onRedo: (state) => {
      form.setTitle(state.title);
      form.setDescription(state.description);
    },
    isOpen,
  });

  const submission = usePublishSubmission({
    form,
    images,
    product,
    productId,
    userId: id,
    isAuthLoading,
    userLocation,
    resolvedCoordinates: location.resolvedCoordinates,
    formRef,
    onClose,
    setOpenEdit,
  });

  const [showPreview, setShowPreview] = useState(false);
  const [showQualityScore, setShowQualityScore] = useState(false);
  const [showTips, setShowTips] = useState(true);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);

  const handleLocateMe = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      submission.setError("Geolocation is not supported in your browser. Please enter your address below.");
      return;
    }

    location.setIsLocating(true);
    submission.setError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        location.setGpsCoordinates({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        });
        location.setIsLocating(false);
      },
      () => {
        location.setIsLocating(false);
        submission.setError(
          "Unable to read your device location. Make sure your pickup address includes city or street.",
        );
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
    );
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reinitialize on dialog or listing changes; changing images is an edit.
  useEffect(() => {
    if (isOpen) {
      if (product) {
        initializeFromProduct(product.images || []);
        form.initializeFromProduct(product);
      } else {
        clearImages();
        form.resetForm(value || "");
      }
      setTimeout(() => {
        setShowPreview(false);
        submission.setPublishState("idle");
        submission.setShakeError(false);
        setShowQualityScore(false);
        setShowTips(true);
        setLightboxIndex(null);
        setShowTemplates(false);
        submission.setError(null);
        submission.setUploadProgress(null);
        undoRedo.clearHistory();
      }, 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, product, value]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && isOpen && !submission.isLoading) {
        e.preventDefault();
        submission.publishHandler();
      }
    };

    if (isOpen) {
      window.addEventListener("keydown", handleKeyDown);
      return () => window.removeEventListener("keydown", handleKeyDown);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, submission.isLoading]);

  const handleVoiceTranscript = (transcript: string) => {
    const currentDesc = form.formData.description;
    const newDesc = currentDesc ? `${currentDesc} ${transcript}` : transcript;
    form.setDescription(newDesc.slice(0, MAX_DESCRIPTION_LENGTH));
  };

  const handleTemplateSelect = (template: { title: string; description: string; tags: string[] }) => {
    const currentTitle = form.formData.title;
    form.setTitle(template.title + (currentTitle || ""));
    form.setDescription(template.description);
    form.setTags(template.tags);
    setShowTemplates(false);
  };

  const showImageError = form.touched.image && images.length === 0;
  const selectedCategory = form.formData.category as keyof typeof categoryConfig;
  const categoryData = selectedCategory ? categoryConfig[selectedCategory] : null;

  if (submission.publishState === "success") {
    return (
      <PublishSuccessView
        isOpen={isOpen}
        onOpenChange={submission.onDialogOpenChange}
        isEditing={!!product}
        scheduledDate={form.formData.scheduledDate}
      />
    );
  }

  return (
    <>
      <Dialog open={isOpen} onOpenChange={submission.onDialogOpenChange}>
        <DialogContent variant="glass" className="max-w-md md:max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
          <div className="absolute top-0 inset-x-0">
            <ProgressBar progress={form.progress} />
          </div>

          <PublishListingHeader
            isEditing={!!product}
            form={form}
            showQualityScore={showQualityScore}
            onShowQualityScoreChange={setShowQualityScore}
            showPreview={showPreview}
            onShowPreviewChange={setShowPreview}
            error={submission.error}
            onDismissError={submission.dismissError}
            uploadProgress={submission.uploadProgress}
          />

          <div
            ref={formRef}
            className={`flex-1 overflow-y-auto overscroll-contain -mx-6 px-6 ${submission.shakeError ? "animate-shake" : ""}`}
            style={{ scrollbarGutter: "stable" }}
          >
            <style>{`
              @keyframes shake {
                0%, 100% { transform: translateX(0); }
                10%, 30%, 50%, 70%, 90% { transform: translateX(-4px); }
                20%, 40%, 60%, 80% { transform: translateX(4px); }
              }
              .animate-shake { animation: shake 0.5s ease-in-out; }
            `}</style>

            <div className={`grid gap-6 py-2 ${showPreview ? "md:grid-cols-2" : "grid-cols-1"}`}>
              <div className="space-y-5">
                <AriaAnnouncer message={undoRedo.ariaMessage} />

                <PublishListingToolbar
                  category={form.formData.category}
                  showTemplates={showTemplates}
                  onShowTemplatesChange={setShowTemplates}
                  undoRedo={undoRedo}
                  onTemplateSelect={handleTemplateSelect}
                  showTips={showTips}
                  onDismissTips={() => setShowTips(false)}
                  categoryTips={categoryData?.tips}
                />

                {/* Media Upload Step Component */}
                <MediaUploadStep
                  images={images}
                  imageError={imageError}
                  showImageError={showImageError}
                  isCompressing={isCompressing}
                  isDragOver={isDragOver}
                  draggedImageId={draggedImageId}
                  fileInputRef={inputFileRef}
                  removeImage={removeImage}
                  onReplaceCover={replaceCover}
                  handleChangeFile={handleChangeFile}
                  handleDrop={handleDrop}
                  handleDragOver={handleDragOver}
                  handleDragLeave={handleDragLeave}
                  onFileInputClick={onFileInputClick}
                  handleImageDragStart={handleImageDragStart}
                  handleImageDragOver={handleImageDragOver}
                  handleImageDragEnd={handleImageDragEnd}
                  onOpenLightbox={(idx) => setLightboxIndex(idx)}
                />

                {/* Basic Details Step Component */}
                <BasicDetailsStep
                  category={form.formData.category}
                  onCategoryChange={(cat) => {
                    form.setCategory(cat);
                    setShowTips(true);
                  }}
                  title={form.formData.title}
                  onTitleChange={form.setTitle}
                  description={form.formData.description}
                  onDescriptionChange={form.setDescription}
                  condition={form.formData.condition}
                  onConditionChange={form.setCondition}
                  showCategoryError={form.showCategoryError}
                  showTitleError={form.showTitleError}
                  onVoiceTranscript={handleVoiceTranscript}
                  onTitleSuggestionSelect={(sug) => form.setTitle(sug)}
                />

                {/* Location & Pickup Step Component */}
                <LocationPickupStep
                  address={form.formData.address}
                  onAddressChange={form.setAddress}
                  time={form.formData.time}
                  onTimeChange={form.setTime}
                  metroStation={form.formData.metroStation}
                  onMetroStationChange={form.setMetroStation}
                  tags={form.formData.tags}
                  onTagsChange={form.setTags}
                  dietary={form.formData.dietaryLabels}
                  onDietaryToggle={form.toggleDietaryLabel}
                  isLocating={location.isLocating}
                  hasCoordinates={Boolean(location.resolvedCoordinates)}
                  onLocateMe={handleLocateMe}
                />
              </div>
            </div>
          </div>

          {/* Modal Footer Component */}
          <PublishListingFooter
            isEditing={!!product}
            isLoading={submission.isLoading}
            isFormValid={form.isFormValid}
            imageCount={images.length}
            scheduledDate={form.formData.scheduledDate}
            onPublish={submission.publishHandler}
            onClose={() => {
              onClose();
              setOpenEdit?.(false);
            }}
            onOpenDeleteModal={() => setIsDeleteOpen(true)}
          />
        </DialogContent>
      </Dialog>

      {/* Lightbox Preview */}
      {lightboxIndex !== null && (
        <ImageLightbox images={images} initialIndex={lightboxIndex} onClose={() => setLightboxIndex(null)} />
      )}

      {/* Delete Confirmation Modal */}
      {product && <DeleteCardModal product={product} isOpen={isDeleteOpen} onClose={() => setIsDeleteOpen(false)} />}
    </>
  );
}

export default PublishListingModal;
