"use client";

import { imageAPI } from "@/api/imageAPI";
import { generateListingDraft } from "@/app/actions/ai-draft";
import { createProduct } from "@/app/actions/products";
import { fetchUserAddress } from "@/app/actions/profile";
import { STORAGE_BUCKETS } from "@/constants/storage";
import { LISTING } from "@/constants/validation";
import { resizeImagesForAI } from "@/lib/image/resize-for-ai";
import { useUIStore } from "@/store/zustand/useUIStore";
import { ArrowLeft, PlusCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { ListingTypeSelect } from "./components/ListingTypeSelect";
import { StandardListingFields } from "./components/StandardListingFields";
import { VolunteerApplicationFields } from "./components/VolunteerApplicationFields";
import {
  ALLOWED_IMAGE_TYPES,
  isFoodSafetyType,
  MAX_FILE_SIZE_MB,
  MAX_IMAGES,
  type NewListingFormData,
  VOLUNTEER_SKILLS,
} from "./components/types";

interface NewProductFormProps {
  userId: string;
  /** Initial post type from URL param (e.g., ?type=volunteer) */
  initialType?: string;
  /** Profile data passed from server */
  profile?: {
    first_name?: string | null;
    second_name?: string | null;
    avatar_url?: string | null;
    email?: string | null;
  } | null;
  /** Admin status passed from server */
  isAdmin?: boolean;
}

const FORM_COPY = {
  back: "Back",
  volunteerTitle: "Become a Volunteer",
  listingTitle: "Create New Listing",
  volunteerSubtitle: "Join our community of food heroes making a difference",
  listingSubtitle: "Share food items or services with your community",
} as const;

function validateNewListing(formData: NewListingFormData, selectedImagesCount: number): string | null {
  const isVolunteer = formData.post_type === "volunteer";
  const name = formData.post_name.trim();
  const description = formData.post_description.trim();

  if (!name) return isVolunteer ? "Please enter your name/title" : "Please enter a title";
  if (name.length < LISTING.title.minLength)
    return isVolunteer
      ? `Name must be at least ${LISTING.title.minLength} characters`
      : `Title must be at least ${LISTING.title.minLength} characters`;
  if (name.length > LISTING.title.maxLength)
    return isVolunteer
      ? `Name cannot exceed ${LISTING.title.maxLength} characters`
      : `Title cannot exceed ${LISTING.title.maxLength} characters`;
  if (!description) return isVolunteer ? "Please tell us about yourself" : "Please enter a description";
  if (description.length < 20) {
    return isVolunteer
      ? "Please write at least 20 characters about yourself"
      : "Description must be at least 20 characters";
  }
  if (description.length > LISTING.description.maxLength) {
    return `Description cannot exceed ${LISTING.description.maxLength} characters`;
  }
  if (!isVolunteer && selectedImagesCount === 0) return "Please add at least one image";
  if (!formData.available_hours.trim()) {
    return isVolunteer ? "Please select your availability" : "Please enter availability hours";
  }
  if (!formData.post_address.trim()) return isVolunteer ? "Please enter your location" : "Please enter an address";
  if (
    isFoodSafetyType(formData.post_type) &&
    formData.prepared_at &&
    formData.use_by &&
    formData.use_by < formData.prepared_at
  ) {
    return "Use-by date cannot be earlier than the prepared date";
  }
  return null;
}

function normalizeListingType(type: string): string {
  return type === "business" ? "organisation" : type;
}

export function NewProductForm({ userId, initialType = "food" }: NewProductFormProps) {
  const router = useRouter();
  const normalizedInitialType = normalizeListingType(initialType);
  const storeUserLocation = useUIStore((state) => state.userLocation);

  const [isSubmitting, startSubmitTransition] = useTransition();
  const [isDrafting, setIsDrafting] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [coordinates, setCoordinates] = useState<{ latitude: number; longitude: number } | null>(null);
  const [profileCoordinates, setProfileCoordinates] = useState<{ latitude: number; longitude: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedImages, setSelectedImages] = useState<File[]>([]);
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);

  const [formData, setFormData] = useState<NewListingFormData>({
    post_name: "",
    post_description: "",
    post_type: normalizedInitialType,
    available_hours: "",
    transportation: "pickup",
    post_address: "",
    post_stripped_address: "",
    volunteer_skills: [],
    prepared_at: "",
    use_by: "",
    storage_instructions: "",
    allergens: [],
    may_contain: [],
    ingredients_uncertain: false,
  });

  useEffect(() => {
    setFormData((prev) =>
      prev.post_type === normalizedInitialType ? prev : { ...prev, post_type: normalizedInitialType },
    );
  }, [normalizedInitialType]);

  useEffect(() => {
    if (!userId) return;
    fetchUserAddress()
      .then((result) => {
        if (!result?.success || !result.data) return;
        const savedAddress = result.data.generated_full_address?.trim();
        if (savedAddress) {
          setFormData((prev) => (prev.post_address ? prev : { ...prev, post_address: savedAddress }));
        }
        if (Number.isFinite(result.data.lat) && Number.isFinite(result.data.long)) {
          setProfileCoordinates({
            latitude: Number(result.data.lat),
            longitude: Number(result.data.long),
          });
        }
      })
      .catch(() => {});
  }, [userId]);

  const resolvedCoordinates =
    coordinates ??
    (storeUserLocation?.latitude !== undefined && storeUserLocation?.longitude !== undefined
      ? { latitude: storeUserLocation.latitude, longitude: storeUserLocation.longitude }
      : profileCoordinates);

  const handleUseCurrentLocation = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setError("Geolocation is not supported in your browser. Please enter your address above.");
      return;
    }

    setIsLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setCoordinates({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        });
        setIsLocating(false);
      },
      () => {
        setIsLocating(false);
        setError("Unable to read your device location. Make sure your pickup address includes city or street.");
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
    );
  }, []);

  const isVolunteerForm = formData.post_type === "volunteer";

  const handleSkillToggle = (skillId: string) => {
    setFormData((prev) => ({
      ...prev,
      volunteer_skills: prev.volunteer_skills.includes(skillId)
        ? prev.volunteer_skills.filter((id) => id !== skillId)
        : [...prev.volunteer_skills, skillId],
    }));
  };

  const handleAllergenToggle = (field: "allergens" | "may_contain", token: string) => {
    setFormData((prev) => ({
      ...prev,
      [field]: prev[field].includes(token) ? prev[field].filter((t) => t !== token) : [...prev[field], token],
    }));
  };

  const handleUncertainToggle = (value: boolean) => {
    setFormData((prev) => ({ ...prev, ingredients_uncertain: value }));
  };

  const handleInputChange = (field: keyof NewListingFormData, value: string) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    setError(null);
  };

  const handleImageSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);

      if (selectedImages.length + files.length > MAX_IMAGES) {
        setError(`You can only upload up to ${MAX_IMAGES} images`);
        return;
      }

      const validFiles: File[] = [];
      const newPreviews: string[] = [];

      for (const file of files) {
        if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
          setError(`Invalid file type: ${file.name}. Please use PNG, JPEG, or WebP.`);
          continue;
        }
        if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
          setError(`File ${file.name} is too large. Maximum size is ${MAX_FILE_SIZE_MB}MB.`);
          continue;
        }
        validFiles.push(file);
        newPreviews.push(URL.createObjectURL(file));
      }

      setSelectedImages((prev) => [...prev, ...validFiles]);
      setImagePreviews((prev) => [...prev, ...newPreviews]);
      e.target.value = "";
    },
    [selectedImages],
  );

  const handleRemoveImage = useCallback((index: number) => {
    setSelectedImages((prev) => prev.filter((_, i) => i !== index));
    setImagePreviews((prev) => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target);
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  const handleAIDraft = useCallback(async () => {
    if (selectedImages.length === 0) {
      setError("Please add at least one image before drafting");
      return;
    }

    setIsDrafting(true);
    setError(null);

    try {
      const base64Images = await resizeImagesForAI(selectedImages);
      const result = await generateListingDraft(base64Images, formData.post_type);

      if (!result.success) {
        setError(result.error?.message || "Failed to generate draft");
        return;
      }

      setFormData((prev) => ({
        ...prev,
        post_name: result.data.title,
        post_description: result.data.description,
      }));
    } catch {
      setError("Failed to generate draft. Please try again.");
    } finally {
      setIsDrafting(false);
    }
  }, [selectedImages, formData.post_type]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validationError = validateNewListing(formData, selectedImages.length);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);

    startSubmitTransition(async () => {
      try {
        let imageUrls: string[] = [];
        if (selectedImages.length > 0) {
          const uploadResult = await imageAPI.uploadBatch(selectedImages, {
            bucket: STORAGE_BUCKETS.POSTS,
          });
          if (uploadResult.error) {
            throw uploadResult.error;
          }
          imageUrls = uploadResult.data.results.map((r) => r.data.url).filter(Boolean);
          if (imageUrls.length === 0) {
            throw new Error("Image upload did not return any image URLs. Please try again.");
          }
        }

        const serverFormData = new FormData();
        serverFormData.set("post_name", formData.post_name.trim());
        serverFormData.set("post_description", formData.post_description.trim());
        serverFormData.set("post_type", normalizeListingType(formData.post_type));
        serverFormData.set("post_address", formData.post_address.trim());
        serverFormData.set("available_hours", formData.available_hours.trim());
        serverFormData.set("transportation", formData.transportation);
        serverFormData.set("images", JSON.stringify(imageUrls));
        serverFormData.set("profile_id", userId);
        if (resolvedCoordinates) {
          serverFormData.set("latitude", String(resolvedCoordinates.latitude));
          serverFormData.set("longitude", String(resolvedCoordinates.longitude));
        }

        // Food-safety fields (t_ca445aa1): only for food-related types, only when filled.
        if (isFoodSafetyType(formData.post_type)) {
          if (formData.prepared_at) serverFormData.set("prepared_at", formData.prepared_at);
          if (formData.use_by) serverFormData.set("use_by", formData.use_by);
          if (formData.storage_instructions.trim())
            serverFormData.set("storage_instructions", formData.storage_instructions.trim());
          // Allergen fields (t_cbde6ef3): JSON arrays; the flag only when set.
          if (formData.allergens.length > 0) serverFormData.set("allergens", JSON.stringify(formData.allergens));
          if (formData.may_contain.length > 0) serverFormData.set("may_contain", JSON.stringify(formData.may_contain));
          if (formData.ingredients_uncertain) serverFormData.set("ingredients_uncertain", "true");
        }

        if (isVolunteerForm && formData.volunteer_skills.length > 0) {
          const skillLabels = formData.volunteer_skills
            .map((skillId) => VOLUNTEER_SKILLS.find((s) => s.id === skillId)?.label)
            .filter(Boolean);
          serverFormData.set("condition", skillLabels.join(","));
        }

        const result = await createProduct(serverFormData);
        if (!result.success) {
          throw new Error(result.error?.message || "Failed to create listing");
        }

        const redirectMap: Record<string, string> = {
          volunteer: "/volunteer?submitted=true",
          challenge: "/challenge?submitted=true",
        };
        const savedType = result.data?.post_type || normalizeListingType(formData.post_type);
        router.push(redirectMap[savedType] || `/${savedType}`);
        router.refresh();
      } catch (err) {
        console.error("Error creating product:", err);
        const message =
          err instanceof Error && err.message.trim() ? err.message : "Failed to create listing. Please try again.";
        setError(message);
      }
    });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-muted/30 to-background dark:from-background dark:to-muted/20 py-8">
      <div className="container mx-auto px-4 max-w-3xl">
        <div className="mb-8">
          <button
            type="button"
            onClick={() => router.back()}
            className="h-9 px-3.5 rounded-full border border-border/80 bg-background/80 hover:bg-muted/60 text-foreground transition-all shadow-2xs hover:shadow-xs active:scale-95 inline-flex items-center gap-2 text-xs font-semibold mb-6"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>{FORM_COPY.back}</span>
          </button>
          <div className="flex items-center gap-3.5 mb-2">
            <div className="flex size-11 items-center justify-center rounded-2xl bg-muted/60 border border-border/80 text-foreground shadow-inner">
              <PlusCircle className="size-6 text-brand" aria-hidden="true" />
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground font-display">
              {isVolunteerForm ? FORM_COPY.volunteerTitle : FORM_COPY.listingTitle}
            </h1>
          </div>
          <p className="text-sm sm:text-base text-muted-foreground leading-relaxed">
            {isVolunteerForm ? FORM_COPY.volunteerSubtitle : FORM_COPY.listingSubtitle}
          </p>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="relative overflow-hidden rounded-3xl border border-border/80 bg-card/95 backdrop-blur-2xl shadow-xl p-6 sm:p-10 space-y-6">
            {error && (
              <div role="alert" className="p-4 bg-destructive/10 border border-destructive/30 rounded-2xl">
                <p className="text-destructive text-sm font-medium">{error}</p>
              </div>
            )}

            <ListingTypeSelect value={formData.post_type} onChange={(value) => handleInputChange("post_type", value)} />

            {isVolunteerForm ? (
              <VolunteerApplicationFields
                formData={formData}
                imagePreviews={imagePreviews}
                isSubmitting={isSubmitting}
                isLocating={isLocating}
                hasCoordinates={Boolean(resolvedCoordinates)}
                onLocateMe={handleUseCurrentLocation}
                onInputChange={handleInputChange}
                onSkillToggle={handleSkillToggle}
                onImageSelect={handleImageSelect}
                onRemoveImage={handleRemoveImage}
                onCancel={() => router.back()}
              />
            ) : (
              <StandardListingFields
                formData={formData}
                selectedImagesCount={selectedImages.length}
                imagePreviews={imagePreviews}
                isDrafting={isDrafting}
                isSubmitting={isSubmitting}
                isLocating={isLocating}
                hasCoordinates={Boolean(resolvedCoordinates)}
                onLocateMe={handleUseCurrentLocation}
                onInputChange={handleInputChange}
                onAllergenToggle={handleAllergenToggle}
                onUncertainToggle={handleUncertainToggle}
                onImageSelect={handleImageSelect}
                onRemoveImage={handleRemoveImage}
                onAIDraft={handleAIDraft}
                onCancel={() => router.back()}
              />
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
