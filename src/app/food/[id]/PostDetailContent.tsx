"use client";

const STAR_VALUES = [1, 2, 3, 4, 5] as const;

import { togglePostLike } from "@/app/actions/post-engagement";
import { SacramentoDonationCard } from "@/components/oneProduct/SacramentoDonationCard";
import { PostTypeBadge } from "@/components/post/PostTypeBadge";
import { ReportPostDialog } from "@/components/reports";
import { ShareButton } from "@/components/share/ShareButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { standardizeDisplayAddress } from "@/lib/address-standardizer";
import { getCoverCredit } from "@/lib/cover-provenance";
import type { AuthUser } from "@/lib/data/auth";
import { formatListingAuthorLabel } from "@/lib/data/author-display";
import { normalizeImageUrl } from "@/lib/image";
import { siteConfig } from "@/lib/metadata";
import { cn } from "@/lib/utils";
import type { InitialProductStateType } from "@/types/product.types";
import { getProductDetailUrl } from "@/utils/categoryMapping";
import { hasExactPublicLocation } from "@/utils/publicPlaces";
import {
  AlertTriangle,
  ArrowDown,
  Building2,
  CheckCircle2,
  Clock,
  Compass,
  Flag,
  Heart,
  HeartHandshake,
  MapPin,
  Navigation,
  PauseCircle,
  ShieldCheck,
  Star,
  Truck,
  User,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useState, useTransition } from "react";
import { PostGallery } from "./PostGallery";
import {
  DETAIL_LABELS,
  buildDirectionsHref,
  buildNeighborhoodMapHref,
  getSafeDisplayCoordinates,
} from "./listing-detail-helpers";

interface PostDetailContentProps {
  post: InitialProductStateType;
  user: AuthUser | null;
  isAdmin?: boolean;
  isModal?: boolean;
  /** Interactive map rendered inside the location section. */
  locationSlot?: ReactNode;
}

export function PostDetailContent({
  post,
  user,
  isAdmin = false,
  isModal = false,
  locationSlot,
}: PostDetailContentProps) {
  const t = useTranslations();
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
  const validImages = [
    ...new Set(
      rawImages.map(normalizeImageUrl).filter((url): url is string => !!url),
    ),
  ];
  const coverCredit = getCoverCredit(post.metadata);

  // Rating and review count summary
  const hasRating =
    (post.five_star != null && post.five_star > 0) ||
    (post.four_star != null && post.four_star > 0);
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

  const isOrg =
    post.post_type === "fridge" ||
    post.post_type === "foodbank" ||
    post.post_type === "pantry";
  const isCommunitySite =
    post.post_type === "pantry" || post.post_type === "fridge";
  const isExactLocation = hasExactPublicLocation(post.post_type);
  const metadata = post.metadata as Record<string, unknown> | undefined;
  const pointPerson = post.point_person_name || metadata?.point_person_name;
  const address = standardizeDisplayAddress(
    post.post_stripped_address || post.post_address,
  );
  const safeCoords = getSafeDisplayCoordinates(post);
  const neighborhoodMapHref = buildNeighborhoodMapHref(
    post.post_type,
    safeCoords,
  );
  const directionsHref = buildDirectionsHref(safeCoords);
  const availableHoursText =
    typeof post.available_hours === "string" ? post.available_hours.trim() : "";
  const hasMeaningfulHours = Boolean(
    availableHoursText.replace(/[-–—.\s]/g, ""),
  );
  const displayHours = hasMeaningfulHours
    ? availableHoursText
    : post.partner_status
      ? "See hours & notes"
      : "Anytime";
  const detailPath = getProductDetailUrl(post.post_type, post.id);
  const shareUrl = `${siteConfig.url}${detailPath}`;
  const descriptionText =
    typeof post.post_description === "string"
      ? post.post_description.trim()
      : "";
  const transportationText =
    typeof post.transportation === "string" ? post.transportation.trim() : "";
  const section = "border-t border-border py-6 sm:py-8";

  const primaryAction = canEdit ? (
    <>
      <Button
        onClick={handleEditPost}
        variant="brand"
        size="xl"
        className="min-w-0 flex-1 font-semibold"
      >
        {isAdmin && !isOwner
          ? `${t("edit_listing")} (Admin)`
          : t("edit_listing")}
      </Button>
      {isOwner && (
        <Button asChild variant="outline" size="xl" className="shrink-0">
          <Link href="/user-listings">{t("my_listings")}</Link>
        </Button>
      )}
    </>
  ) : (
    <>
      <Button
        onClick={handleContactSharer}
        variant="brand"
        size="xl"
        className="min-w-0 flex-1 font-semibold active:scale-[0.98]"
      >
        {isAuth ? t("contact_sharer") : t("login_to_contact")}
      </Button>
      {isAuth && (
        <ReportPostDialog
          postId={post.id}
          postName={post.post_name}
          trigger={
            <Button
              variant="outline"
              size="icon-lg"
              className="shrink-0 text-muted-foreground hover:text-destructive"
              aria-label={t("report_post")}
            >
              <Flag />
            </Button>
          }
        />
      )}
    </>
  );

  return (
    <div className={cn(!isModal && "pb-6 lg:pb-0")}>
      {/* Title block */}
      <header
        className={cn(
          "flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between",
          isModal && "px-6 pt-6",
        )}
      >
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <PostTypeBadge
              postType={post.post_type}
              variant="subtle"
              size="sm"
            />
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
                post.is_arranged
                  ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  post.is_arranged ? "bg-amber-500" : "bg-emerald-500",
                )}
              />
              {post.is_arranged ? "Reserved" : "Available"}
            </span>
          </div>
          <h1
            id="detail-heading"
            tabIndex={-1}
            className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-4xl [text-wrap:balance] focus:outline-none"
          >
            {post.post_name}
          </h1>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground">
            <span className="flex items-center gap-1 font-medium text-foreground">
              <Star
                className="size-3.5 fill-amber-400 text-amber-400"
                aria-hidden="true"
              />
              <span>
                {ratingScore ? `${ratingScore} (${totalReviews})` : "New"}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="flex min-w-0 items-center gap-1">
              <MapPin
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="truncate">{address}</span>
            </span>
            {safeCoords && !isModal && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href="#pd-where"
                  className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <span>{DETAIL_LABELS.jumpToMap}</span>
                  <ArrowDown className="size-3.5" aria-hidden="true" />
                </a>
              </>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ShareButton
            url={shareUrl}
            title={post.post_name}
            description={post.post_description}
            variant="default"
          />
          <Button
            type="button"
            variant="outline"
            onClick={handleToggleSave}
            disabled={isPendingSave}
            aria-pressed={isSaved}
            className="h-10 gap-2 rounded-full px-4 font-medium active:scale-[0.98]"
            aria-label={isSaved ? "Saved to wishlist" : "Save to wishlist"}
          >
            <Heart
              className={cn(isSaved && "fill-brand text-brand")}
              aria-hidden="true"
            />
            <span>{isSaved ? "Saved" : "Save"}</span>
          </Button>
        </div>
      </header>

      <PostGallery
        className={cn("mt-5", isModal && "mx-6")}
        postId={post.id}
        title={post.post_name}
        images={validImages}
        coverCredit={coverCredit}
        isModal={isModal}
        emptyLabel={
          post.post_type === "food" || post.post_type === "vegan"
            ? "Community Food"
            : "Community Listing"
        }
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
          <div className="flex items-center justify-between gap-4 pb-6">
            <div className="flex min-w-0 items-center gap-4">
              <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted ring-1 ring-border/60 text-foreground">
                {isOrg ? (
                  <Building2 className="size-6" aria-hidden="true" />
                ) : (
                  <User className="size-6" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-muted-foreground">
                  {post.post_type === "foodbank"
                    ? "Food Bank Entity"
                    : "Hosted by"}
                </p>
                <p className="truncate text-base font-semibold text-foreground">
                  {isOrg
                    ? post.host_entity ||
                      (metadata?.host_company as string | undefined) ||
                      (post.post_type === "foodbank" ||
                      post.post_type === "pantry"
                        ? post.post_name
                        : "Community Host")
                    : formatListingAuthorLabel(
                        post.post_type,
                        post.author_name,
                      )}
                </p>
                {Boolean(pointPerson) && (
                  <p className="truncate text-sm text-muted-foreground">{`Contact: ${String(pointPerson)}`}</p>
                )}
              </div>
            </div>
            <Badge
              variant="outline"
              className="hidden shrink-0 rounded-full text-xs font-medium sm:inline-flex"
            >
              {isOrg
                ? DETAIL_LABELS.communityOrgBadge
                : DETAIL_LABELS.communitySharerBadge}
            </Badge>
          </div>

          {/* At-a-Glance Highlights Strip (Non-tabbed summary) */}
          <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <Clock className="size-4 text-primary" aria-hidden="true" />
                <span>{DETAIL_LABELS.pickupWindowTitle}</span>
              </div>
              <p className="mt-1.5 text-sm font-semibold text-foreground [text-wrap:pretty]">
                {displayHours}
              </p>
            </div>
            <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <HeartHandshake
                  className="size-4 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
                <span>{DETAIL_LABELS.freeShareTitle}</span>
              </div>
              <p className="mt-1.5 text-sm font-semibold text-foreground [text-wrap:pretty]">
                {DETAIL_LABELS.freeShareSubtitle}
              </p>
            </div>
            <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <Truck className="size-4 text-primary" aria-hidden="true" />
                <span>{DETAIL_LABELS.pickupModeTitle}</span>
              </div>
              <p className="mt-1.5 text-sm font-semibold capitalize text-foreground">
                {transportationText || DETAIL_LABELS.pickupModeFallback}
              </p>
            </div>
          </div>

          {/* Status notices */}
          {!post.is_active && (
            <p className="mb-6 flex items-center gap-2 rounded-2xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm font-medium text-amber-800 dark:text-amber-300">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              <span>{t("this_listing_is_no_longer_active")}</span>
            </p>
          )}
          {post.is_arranged && (
            <p className="mb-6 flex items-center gap-2 rounded-2xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-sm font-medium text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
              <span>{t("this_item_has_been_arranged")}</span>
            </p>
          )}

          {/* Description */}
          <SacramentoDonationCard listing={post} />

          {descriptionText && (
            <section className={section} aria-labelledby="pd-about">
              <div
                className={
                  isCommunitySite
                    ? "rounded-2xl border border-primary/15 bg-primary/5 p-5 sm:p-6"
                    : undefined
                }
              >
                <h2
                  id="pd-about"
                  className="mb-3 font-display text-xl font-semibold"
                >
                  {t("description")}
                </h2>
                <p className="max-w-prose whitespace-pre-line text-base leading-relaxed text-foreground/90 [text-wrap:pretty] [overflow-wrap:anywhere]">
                  {descriptionText}
                </p>
              </div>
            </section>
          )}

          {/* Food safety (t_ca445aa1): prepared date, use-by date, storage notes */}
          {post.prepared_at || post.use_by || post.storage_instructions ? (
            <section
              id="pd-food-safety"
              className={cn(section, "scroll-mt-48")}
              aria-labelledby="pd-food-safety-heading"
            >
              <h2
                id="pd-food-safety-heading"
                className="mb-3 font-display text-xl font-semibold"
              >
                {t("food_safety")}
              </h2>
              <dl className="space-y-2 text-base">
                {post.prepared_at ? (
                  <div className="flex gap-2">
                    <dt className="shrink-0 text-muted-foreground">
                      {t("prepared_at")}
                    </dt>
                    <dd className="font-medium text-foreground">
                      {formatFoodSafetyDate(post.prepared_at)}
                    </dd>
                  </div>
                ) : null}
                {post.use_by ? (
                  <div className="flex gap-2">
                    <dt className="shrink-0 text-muted-foreground">
                      {t("use_by")}
                    </dt>
                    <dd className="font-medium text-foreground">
                      {formatFoodSafetyDate(post.use_by)}
                    </dd>
                  </div>
                ) : null}
                {post.storage_instructions ? (
                  <div className="flex gap-2">
                    <dt className="shrink-0 text-muted-foreground">
                      {t("storage_instructions")}
                    </dt>
                    <dd className="whitespace-pre-line text-foreground/90 [overflow-wrap:anywhere]">
                      {post.storage_instructions}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </section>
          ) : null}

          {/* Location & Embedded Interactive Map (Non-tabbed) */}
          <section
            id="pd-where"
            className={cn(section, "scroll-mt-48")}
            aria-labelledby="pd-where-heading"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2
                    id="pd-where-heading"
                    className="font-display text-xl font-semibold"
                  >
                    {t("address")}
                  </h2>
                  {isExactLocation ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                      <ShieldCheck className="size-3.5" aria-hidden="true" />
                      {DETAIL_LABELS.exactLocationBadge}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                      <AlertTriangle className="size-3.5" aria-hidden="true" />
                      {DETAIL_LABELS.approxZoneBadge}
                    </span>
                  )}
                </div>
                <p className="mt-2 flex items-center gap-2 text-base font-medium text-foreground">
                  <MapPin
                    className="size-4 shrink-0 text-primary"
                    aria-hidden="true"
                  />
                  <span>{address}</span>
                </p>
                <p className="mt-1.5 text-sm text-muted-foreground [text-wrap:pretty]">
                  {isExactLocation
                    ? DETAIL_LABELS.exactLocationDetail
                    : t("location_approximate_disclaimer")}
                </p>
              </div>

              {safeCoords && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="h-9 rounded-full px-3.5"
                  >
                    <Link href={neighborhoodMapHref}>
                      <Compass className="size-3.5" aria-hidden="true" />
                      <span>{DETAIL_LABELS.openFullMap}</span>
                    </Link>
                  </Button>
                  {directionsHref && (
                    <Button
                      asChild
                      variant="default"
                      size="sm"
                      className="h-9 rounded-full px-3.5"
                    >
                      <a
                        href={directionsHref}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Navigation className="size-3.5" aria-hidden="true" />
                        <span>{DETAIL_LABELS.getDirections}</span>
                      </a>
                    </Button>
                  )}
                </div>
              )}
            </div>

            {safeCoords && locationSlot ? (
              <div className="mt-5 h-[340px] overflow-hidden rounded-3xl border border-border/80 bg-muted shadow-md ring-1 ring-border/40 sm:h-[400px] lg:h-[440px]">
                {locationSlot}
              </div>
            ) : safeCoords ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/80 bg-muted/40 p-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {address}
                  </p>
                  <p className="text-xs text-muted-foreground">{`${safeCoords.lat.toFixed(4)}, ${safeCoords.lng.toFixed(4)}`}</p>
                </div>
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="shrink-0 rounded-full"
                >
                  <Link href={neighborhoodMapHref}>
                    <MapPin className="size-3.5" aria-hidden="true" />
                    {t("Home.nav_map")}
                  </Link>
                </Button>
              </div>
            ) : (
              <div className="mt-4 flex items-center gap-3 rounded-2xl border border-dashed border-border bg-muted/30 p-5 text-sm">
                <MapPin
                  className="size-5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-medium text-foreground">
                    {DETAIL_LABELS.mapEmptyTitle}
                  </p>
                  <p className="text-muted-foreground">
                    {DETAIL_LABELS.mapEmptyDescription}
                  </p>
                </div>
              </div>
            )}
          </section>

          {/* Activity and rating */}
          <section className={cn(section, "space-y-6")}>
            <ul className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-muted-foreground">
              <li>
                <span className="font-semibold text-foreground">
                  {likeCount}
                </span>{" "}
                likes
              </li>
              <li>
                <span className="font-semibold text-foreground">
                  {post.post_views || 0}
                </span>{" "}
                views
              </li>
              <li>
                {t("posted")}{" "}
                <span className="font-semibold text-foreground">
                  {new Date(post.created_at).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })}
                </span>
              </li>
            </ul>
            {!isOwner && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span
                  id="pd-rate"
                  className="text-sm font-medium text-foreground"
                >
                  Rate this listing:
                </span>
                <div
                  className="flex items-center"
                  role="group"
                  aria-labelledby="pd-rate"
                >
                  {STAR_VALUES.map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => onStarClick(star - 1)}
                      aria-pressed={star <= rating}
                      className="flex size-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`Rate ${star} stars`}
                    >
                      <Star
                        className={cn(
                          "size-5 transition-colors",
                          star <= rating
                            ? "fill-amber-400 text-amber-400"
                            : "text-muted-foreground/40",
                        )}
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {isModal && <AboutPostCard post={post} className={section} />}
        </div>

        {/* Action card (desktop, sticky) / bottom bar (mobile) */}
        <aside
          aria-label={t("contact_sharer")}
          data-detail-dock={!isModal ? "" : undefined}
          className={cn(
            "z-40 border-t border-border/80 bg-background/95 p-4 backdrop-blur-lg shadow-[0_-8px_30px_rgba(0,0,0,0.08)] pb-[max(0.875rem,env(safe-area-inset-bottom))]",
            isModal
              ? "sticky bottom-0 -mx-6 lg:static lg:mx-0"
              : "fixed inset-x-0 bottom-0 lg:static lg:inset-auto",
            "lg:sticky lg:top-48 lg:rounded-2xl lg:border lg:border-border/80 lg:bg-card/95 lg:p-6 lg:pb-6 lg:shadow-lg lg:backdrop-blur-md",
          )}
        >
          <div className="hidden space-y-3.5 pb-5 lg:block">
            <div className="flex items-center justify-between gap-2">
              <p className="font-display text-xl font-semibold text-foreground">
                {t("available")}
              </p>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
                  post.is_arranged
                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                )}
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    post.is_arranged ? "bg-amber-500" : "bg-emerald-500",
                  )}
                />
                {post.is_arranged ? "Reserved" : "Open"}
              </span>
            </div>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Clock
                className="size-4 shrink-0 text-primary"
                aria-hidden="true"
              />
              <span>{displayHours}</span>
            </p>
            <div className="flex items-start justify-between gap-2 text-sm text-muted-foreground">
              <p className="flex min-w-0 items-center gap-2">
                <MapPin
                  className="size-4 shrink-0 text-primary"
                  aria-hidden="true"
                />
                <span className="truncate">{address}</span>
              </p>
              {safeCoords && !isModal && (
                <a
                  href="#pd-where"
                  className="shrink-0 text-xs font-medium text-primary underline-offset-4 hover:underline"
                >
                  {DETAIL_LABELS.jumpToMap}
                </a>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">{primaryAction}</div>
          {!isModal && (
            <p className="mt-3.5 hidden text-center text-xs text-muted-foreground lg:block [text-wrap:pretty]">
              {isExactLocation
                ? DETAIL_LABELS.exactLocationDetail
                : t("location_approximate_disclaimer")}
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}

function AboutPostCard({
  post,
  className,
}: {
  post: InitialProductStateType;
  className?: string;
}) {
  const t = useTranslations();

  return (
    <section className={className} aria-labelledby="pd-meta">
      <h2 id="pd-meta" className="mb-3 font-display text-xl font-semibold">
        {t("about_this_listing")}
      </h2>
      <dl className="divide-y divide-border text-sm">
        <div className="flex items-center justify-between py-3">
          <dt className="text-muted-foreground">{t("category")}</dt>
          <dd>
            <PostTypeBadge
              postType={post.post_type}
              variant="subtle"
              size="sm"
            />
          </dd>
        </div>
        <div className="flex items-center justify-between py-3">
          <dt className="text-muted-foreground">{t("posted")}</dt>
          <dd className="font-medium text-foreground">
            {new Date(post.created_at).toLocaleDateString("en-US", {
              year: "numeric",
              month: "short",
              day: "numeric",
            })}
          </dd>
        </div>
        <div className="flex items-center justify-between py-3">
          <dt className="text-muted-foreground">{t("status")}</dt>
          <dd>
            <Badge variant="outline" className="font-medium">
              {post.is_active ? "Active" : "Inactive"}
            </Badge>
          </dd>
        </div>
      </dl>
    </section>
  );
}
