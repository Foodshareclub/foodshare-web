"use client";

import { togglePostLike } from "@/app/actions/post-engagement";
import { standardizeDisplayAddress } from "@/lib/address-standardizer";
import { getCoverCredit } from "@/lib/cover-provenance";
import { normalizeImageUrl } from "@/lib/image";
import { siteConfig } from "@/lib/metadata";
import { cn } from "@/lib/utils";
import { getProductDetailUrl } from "@/utils/categoryMapping";
import { hasExactPublicLocation } from "@/utils/publicPlaces";
import { PauseCircle } from "lucide-react";
import { useFormatter } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { PostGallery } from "./PostGallery";
import { buildDirectionsHref, buildNeighborhoodMapHref, getSafeDisplayCoordinates } from "./listing-detail-helpers";
import { AboutPostCard } from "./post-detail/about-post-card";
import { ActionDock } from "./post-detail/action-dock";
import { ActivityRatingSection } from "./post-detail/activity-rating-section";
import { DescriptionSection } from "./post-detail/description-section";
import { FoodSafetySection } from "./post-detail/food-safety-section";
import { HighlightsStrip } from "./post-detail/highlights-strip";
import { HostAttribution } from "./post-detail/host-attribution";
import { LocationSection } from "./post-detail/location-section";
import { PrimaryActions } from "./post-detail/primary-actions";
import { StatusNotices } from "./post-detail/status-notices";
import { PostDetailTitleBlock } from "./post-detail/title-block";
import type { PostDetailContentProps } from "./post-detail/types";

export function PostDetailContent({
  post,
  user,
  isAdmin = false,
  isModal = false,
  locationSlot,
}: PostDetailContentProps) {
  const formatter = useFormatter();
  const router = useRouter();

  // Date-only values ("YYYY-MM-DD") are parsed into a local date so western
  // timezones do not render the previous day (UTC-midnight shift).
  const formatFoodSafetyDate = (value: string) => {
    const parts = value.split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return value;
    const [year, month, day] = parts;
    const date = new Date(year, month - 1, day);
    if (Number.isNaN(date.getTime())) return value;
    return formatter.dateTime(date, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  };

  const isAuth = !!user;
  const userId = user?.id || "";
  const isOwner = userId === post.profile_id;
  const canEdit = isOwner || isAdmin;

  const [rating, setRating] = useState(0);
  const [isSaved, setIsSaved] = useState(false);
  const [likeCount, setLikeCount] = useState(post.post_like_counter || 0);
  const [isPendingSave, startSaveTransition] = useTransition();
  const rawImages = Array.isArray(post.images) ? post.images : [];
  const validImages = [...new Set(rawImages.map(normalizeImageUrl).filter((url): url is string => !!url))];
  const coverCredit = getCoverCredit(post.metadata);

  // Rating and review count summary
  const hasRating = (post.five_star != null && post.five_star > 0) || (post.four_star != null && post.four_star > 0);
  const totalReviews = (post.five_star ?? 0) + (post.four_star ?? 0);
  const ratingScore = hasRating
    ? (
        ((post.five_star ?? 0) * 5 + (post.four_star ?? 0) * 4) /
        ((post.five_star ?? 0) + (post.four_star ?? 0))
      ).toFixed(1)
    : null;

  const onStarClick = (index: number) => {
    setRating(index + 1);
  };

  const handleToggleSave = () => {
    if (!isAuth) {
      router.push("/auth/login");
      return;
    }
    const previousSaved = isSaved;
    setIsSaved(!previousSaved);
    setLikeCount((prev) => (previousSaved ? Math.max(0, prev - 1) : prev + 1));

    startSaveTransition(async () => {
      try {
        const result = await togglePostLike(post.id);
        if (result.success && result.data) {
          setIsSaved(result.data.isLiked);
          setLikeCount(result.data.likeCount);
        }
      } catch {
        setIsSaved(previousSaved);
        setLikeCount(post.post_like_counter || 0);
      }
    });
  };

  const handleContactSharer = () => {
    if (!isAuth) {
      router.push("/auth/login");
      return;
    }
    router.push(`/chat?food=${post.id}`);
  };

  const handleEditPost = () => {
    router.push(`/food/${post.id}/edit`);
  };

  const isOrg = post.post_type === "fridge" || post.post_type === "foodbank" || post.post_type === "pantry";
  const isCommunitySite = post.post_type === "pantry" || post.post_type === "fridge";
  const isExactLocation = hasExactPublicLocation(post.post_type);
  const metadata = post.metadata as Record<string, unknown> | undefined;
  const pointPerson = post.point_person_name || metadata?.point_person_name;
  const address = standardizeDisplayAddress(post.post_stripped_address || post.post_address);
  const safeCoords = getSafeDisplayCoordinates(post);
  const neighborhoodMapHref = buildNeighborhoodMapHref(post.post_type, safeCoords);
  const directionsHref = buildDirectionsHref(safeCoords);
  const availableHoursText = typeof post.available_hours === "string" ? post.available_hours.trim() : "";
  const hasMeaningfulHours = Boolean(availableHoursText.replace(/[-–—.\s]/g, ""));
  const displayHours = hasMeaningfulHours ? availableHoursText : post.partner_status ? "See hours & notes" : "Anytime";
  const detailPath = getProductDetailUrl(post.post_type, post.id);
  const shareUrl = `${siteConfig.url}${detailPath}`;
  const descriptionText = typeof post.post_description === "string" ? post.post_description.trim() : "";
  const transportationText = typeof post.transportation === "string" ? post.transportation.trim() : "";
  const section = "border-t border-border py-6 sm:py-8";

  const primaryAction = (
    <PrimaryActions
      canEdit={canEdit}
      isAdmin={isAdmin}
      isOwner={isOwner}
      isAuth={isAuth}
      post={post}
      onEditPost={handleEditPost}
      onContactSharer={handleContactSharer}
    />
  );

  return (
    <div className={cn(!isModal && "pb-6 lg:pb-0")}>
      {/* Title block */}
      <PostDetailTitleBlock
        post={post}
        isModal={isModal}
        ratingScore={ratingScore}
        totalReviews={totalReviews}
        address={address}
        safeCoords={safeCoords}
        shareUrl={shareUrl}
        isSaved={isSaved}
        isPendingSave={isPendingSave}
        onToggleSave={handleToggleSave}
      />

      <PostGallery
        className={cn("mt-5", isModal && "mx-6")}
        postId={post.id}
        title={post.post_name}
        images={validImages}
        coverCredit={coverCredit}
        isModal={isModal}
        emptyLabel={post.post_type === "food" || post.post_type === "vegan" ? "Community Food" : "Community Listing"}
        badge={
          post.is_active === false ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-background/90 px-2.5 py-1 text-xs font-medium text-foreground shadow-sm backdrop-blur-xs">
              <PauseCircle className="size-3.5" aria-hidden="true" />
              Inactive
            </span>
          ) : undefined
        }
      />

      <div
        className={cn(
          "mt-8 grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_380px]",
          isModal && "px-6 pb-6",
        )}
      >
        <div className="min-w-0">
          {/* Host / attribution */}
          <HostAttribution post={post} isOrg={isOrg} metadata={metadata} pointPerson={pointPerson} />

          {/* At-a-Glance Highlights Strip (Non-tabbed summary) */}
          <HighlightsStrip displayHours={displayHours} transportationText={transportationText} />

          {/* Status notices */}
          <StatusNotices post={post} />

          {/* Description */}
          <DescriptionSection
            post={post}
            descriptionText={descriptionText}
            isCommunitySite={isCommunitySite}
            section={section}
          />

          {/* Food safety (t_ca445aa1): prepared date, use-by date, storage notes */}
          <FoodSafetySection post={post} formatFoodSafetyDate={formatFoodSafetyDate} section={section} />

          {/* Location & Embedded Interactive Map (Non-tabbed) */}
          <LocationSection
            isExactLocation={isExactLocation}
            address={address}
            safeCoords={safeCoords}
            neighborhoodMapHref={neighborhoodMapHref}
            directionsHref={directionsHref}
            locationSlot={locationSlot}
            section={section}
          />

          {/* Activity and rating */}
          <ActivityRatingSection
            post={post}
            likeCount={likeCount}
            isOwner={isOwner}
            rating={rating}
            onStarClick={onStarClick}
            section={section}
          />

          {isModal && <AboutPostCard post={post} className={section} />}
        </div>

        {/* Action card (desktop, sticky) / bottom bar (mobile) */}
        <ActionDock
          post={post}
          isModal={isModal}
          displayHours={displayHours}
          address={address}
          safeCoords={safeCoords}
          isExactLocation={isExactLocation}
          primaryAction={primaryAction}
        />
      </div>
    </div>
  );
}
