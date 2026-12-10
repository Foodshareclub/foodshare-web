import { type InitialProductStateType, getCoordinates } from "@/types/product.types";
import { approximateLocation } from "@/utils/postgis";
import { hasExactPublicLocation } from "@/utils/publicPlaces";

export interface CategoryNavMeta {
  feedHref: string;
  mapSlug: string;
  categoryKey: string;
}

const CATEGORY_NAV_META: Record<string, CategoryNavMeta> = {
  food: { feedHref: "/food", mapSlug: "food", categoryKey: "categories.food" },
  thing: { feedHref: "/thing", mapSlug: "things", categoryKey: "categories.things" },
  things: { feedHref: "/thing", mapSlug: "things", categoryKey: "categories.things" },
  borrow: { feedHref: "/borrow", mapSlug: "borrow", categoryKey: "categories.borrow" },
  wanted: { feedHref: "/wanted", mapSlug: "wanted", categoryKey: "categories.wanted" },
  foodbank: { feedHref: "/foodbank", mapSlug: "foodbanks", categoryKey: "categories.foodbanks" },
  foodbanks: { feedHref: "/foodbank", mapSlug: "foodbanks", categoryKey: "categories.foodbanks" },
  pantry: { feedHref: "/pantry", mapSlug: "pantry", categoryKey: "categories.pantries" },
  pantries: { feedHref: "/pantry", mapSlug: "pantry", categoryKey: "categories.pantries" },
  fridge: { feedHref: "/fridge", mapSlug: "fridges", categoryKey: "categories.fridges" },
  fridges: { feedHref: "/fridge", mapSlug: "fridges", categoryKey: "categories.fridges" },
  vegan: { feedHref: "/vegan", mapSlug: "vegan", categoryKey: "categories.vegan" },
  zerowaste: { feedHref: "/zerowaste", mapSlug: "zerowaste", categoryKey: "categories.zerowaste" },
  volunteer: { feedHref: "/volunteer", mapSlug: "volunteers", categoryKey: "categories.volunteers" },
  volunteers: { feedHref: "/volunteer", mapSlug: "volunteers", categoryKey: "categories.volunteers" },
  organisation: { feedHref: "/organisation", mapSlug: "organisations", categoryKey: "categories.organisations" },
  organisations: { feedHref: "/organisation", mapSlug: "organisations", categoryKey: "categories.organisations" },
  business: { feedHref: "/organisation", mapSlug: "organisations", categoryKey: "categories.organisations" },
};

export interface SafeDisplayCoordinates {
  lat: number;
  lng: number;
  isExact: boolean;
}

export function getCategoryNavMeta(postType: string | null | undefined): CategoryNavMeta {
  const key = postType?.toLowerCase() ?? "food";
  return CATEGORY_NAV_META[key] ?? CATEGORY_NAV_META.food;
}

/**
 * Single source of truth for display coordinates on standalone listing pages and embedded maps.
 * Public community sites keep their exact pin; home listings are deterministically offset 100-200m.
 */
export function getSafeDisplayCoordinates(post: InitialProductStateType): SafeDisplayCoordinates | null {
  const raw = getCoordinates(post);
  if (!raw) return null;

  const isExact = hasExactPublicLocation(post.post_type);
  const shown = isExact ? raw : approximateLocation(raw.lat, raw.lng, post.id);
  return {
    lat: shown.lat,
    lng: shown.lng,
    isExact,
  };
}

export function buildNeighborhoodMapHref(
  postType: string | null | undefined,
  safeCoords: SafeDisplayCoordinates | null,
): string {
  const { mapSlug } = getCategoryNavMeta(postType);
  if (!safeCoords) return `/map/${mapSlug}`;
  const query = new URLSearchParams({
    lat: safeCoords.lat.toFixed(5),
    lng: safeCoords.lng.toFixed(5),
  });
  return `/map/${mapSlug}?${query.toString()}`;
}

export function buildDirectionsHref(safeCoords: SafeDisplayCoordinates | null): string | null {
  if (!safeCoords?.isExact) return null;
  const query = new URLSearchParams({
    api: "1",
    destination: `${safeCoords.lat.toFixed(6)},${safeCoords.lng.toFixed(6)}`,
  });
  return `https://www.google.com/maps/dir/?${query.toString()}`;
}

export const DETAIL_LABELS = {
  brandName: "FoodShare",
  breadcrumbsLabel: "Breadcrumbs",
  freeShareTitle: "Community Share",
  freeShareSubtitle: "Free to pick up from a neighbor or local site",
  pickupWindowTitle: "Pickup Window",
  pickupModeFallback: "Local Pickup",
  pickupModeTitle: "Pickup Arrangement",
  verifiedHubBadge: "Verified Community Hub",
  communityOrgBadge: "Community Organization",
  communitySharerBadge: "Community Sharer",
  exactLocationBadge: "Public Community Site",
  exactLocationDetail: "Exact address and pin shown for easy drop-in.",
  exactMapOverlayPill: "Exact Community Location",
  approxMapOverlayPill: "~200m Privacy Zone",
  approxZoneBadge: "Approximate Area",
  jumpToMap: "View on map",
  openFullMap: "Open full map",
  getDirections: "Get directions",
  mapEmptyTitle: "Map coordinates unavailable",
  mapEmptyDescription: "Contact the host to confirm the exact pickup spot.",
} as const;
