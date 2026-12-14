"use client";

import { EmptyListingState } from "@/components/emptyState/EmptyListingState";
import NavigateButtons from "@/components/navigateButtons/NavigateButtons";
import { ProductGrid } from "@/components/productCard/ProductGrid";
import { Button } from "@/components/ui/button";
import { useLocationResolver } from "@/hooks/useLocationResolver";
import { encodeNearbyCursor } from "@/lib/api/listing-cursor";
import type { NearbyCursor, NearbyPost } from "@/lib/data/nearby-posts";
import { isLegacyHardcodedCoordinates } from "@/lib/location/approximate-location";
import { readNearbyFeedSnapshot, saveNearbyFeedSnapshot } from "@/lib/location/nearby-feed-cache";
import { FALLBACK_RADIUS_METERS, type RadiusSource, resolveClientRadiusMeters } from "@/lib/location/search-radius";
import { type Coordinates, useUIStore } from "@/store/zustand/useUIStore";
import type { InitialProductStateType } from "@/types/product.types";
import { useLocale, useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

// ============================================================================
// Feed requests
//
// Both feeds are GET reads. proxy.ts applies its 30/minute mutation limiter to
// POSTs without a path filter, so a read behind a Server Action would spend
// the same budget as a real write. `success: false` on failure is load-bearing:
// the client keeps the products it already has, whereas an empty `data` array
// would blank the feed.
// ============================================================================

interface NearbyListingsResponse {
  success: boolean;
  data: NearbyPost[];
  hasMore: boolean;
  nextCursor: string | null;
  radius: number;
  error?: string;
}

async function requestNearbyListings(params: {
  lat: number;
  lng: number;
  radius: number;
  postType: string;
  searchTerm?: string;
  cursor: string | null;
}): Promise<NearbyListingsResponse> {
  const query = new URLSearchParams({
    lat: String(params.lat),
    lng: String(params.lng),
    radius: String(params.radius),
    type: params.postType,
  });
  if (params.searchTerm) query.set("q", params.searchTerm);
  if (params.cursor) query.set("cursor", params.cursor);

  try {
    const response = await fetch(`/api/listings/nearby?${query.toString()}`);
    if (!response.ok) {
      return {
        success: false,
        data: [],
        hasMore: false,
        nextCursor: null,
        radius: params.radius,
      };
    }
    return (await response.json()) as NearbyListingsResponse;
  } catch {
    return {
      success: false,
      data: [],
      hasMore: false,
      nextCursor: null,
      radius: params.radius,
    };
  }
}

interface ListingPageResponse {
  success: boolean;
  data: InitialProductStateType[];
  hasMore: boolean;
  nextCursor: number | null;
  error?: string;
}

async function requestListingPage(
  productType: string,
  cursor: number | null,
  searchTerm?: string,
): Promise<ListingPageResponse> {
  const query = new URLSearchParams({ type: productType });
  if (cursor !== null) query.set("cursor", String(cursor));
  if (searchTerm) query.set("q", searchTerm);

  try {
    const response = await fetch(`/api/listings?${query.toString()}`);
    if (!response.ok) {
      return { success: false, data: [], hasMore: false, nextCursor: null };
    }
    return (await response.json()) as ListingPageResponse;
  } catch {
    return { success: false, data: [], hasMore: false, nextCursor: null };
  }
}

interface HomeClientProps {
  initialProducts: InitialProductStateType[];
  initialLoadFailed?: boolean;
  searchTerm?: string;
  productType?: string;
  /** Nearby posts with distance (when location filter is active) */
  nearbyPosts?: NearbyPost[] | null;
  /** Whether location filter is currently active */
  isLocationFiltered?: boolean;
  /** Server-confirmed distance=any: never resolve or fetch a radius */
  isUnrestricted?: boolean;
  /** Current radius in meters */
  radiusMeters?: number;
  /** Why that radius was chosen: URL, saved profile, or regional default */
  radiusSource?: RadiusSource;
  /** Whether more pages are available (from server) */
  initialHasMore?: boolean;
  /** Keyset cursor for next page (from server) */
  initialNextCursor?: NearbyCursor | number | null;
  /** Initial user location resolved on server (from cookie or edge headers) */
  initialLocation?: Coordinates | null;
}

/**
 * HomeClient - Client wrapper for the home page
 * Automatically detects user location and shows nearby posts
 *
 * Flow:
 * 1. On mount, check if URL already has location params (server-rendered with nearby data)
 * 2. If not, request browser geolocation automatically
 * 3. Once location is obtained, fetch nearby posts from the GET read route (no server re-render)
 * 4. Update URL with history.replaceState for shareability (no navigation)
 * 5. Infinite scroll loads more pages from the GET read routes
 */
export function HomeClient({
  initialProducts,
  initialLoadFailed = false,
  searchTerm = "",
  productType = "food",
  nearbyPosts,
  isLocationFiltered = false,
  isUnrestricted = false,
  radiusMeters = FALLBACK_RADIUS_METERS,
  radiusSource = "default",
  initialHasMore = false,
  initialNextCursor = null,
  initialLocation = null,
}: HomeClientProps) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const t = useTranslations();

  // Get stored location from Zustand
  const userLocation = useUIStore((state) => state.userLocation);
  const setTabSearch = useUIStore((state) => state.setTabSearch);

  // Client-side nearby posts state (populated after geolocation detection)
  const [clientNearbyPosts, setClientNearbyPosts] = useState<NearbyPost[] | null>(null);
  const [isClientLocationFiltered, setIsClientLocationFiltered] = useState(false);
  // The radius and country shown in the "Nothing shared within X" empty
  // message, written together so the value and its unit always come from the
  // same fetch. The radius never grows behind the user's back.
  const [displayedSearch, setDisplayedSearch] = useState<{
    radiusMeters: number;
    country: string | null;
  }>({
    radiusMeters,
    country: initialLocation?.country ?? null,
  });
  const locale = useLocale();
  const [isFetchingNearby, setIsFetchingNearby] = useState(false);
  // The unrestricted feed is normally server-rendered. Browser Back can restore
  // this route with an empty server payload while the URL still says
  // distance=any; fetch that first page once on the client rather than leaving
  // the visitor on a false "nothing shared" empty state.
  const [isFetchingInitial, setIsFetchingInitial] = useState(false);
  const [initialRefetchFailed, setInitialRefetchFailed] = useState(false);

  // Auto-resolve user location with permissions query and IP approximation fallback
  const { location: resolvedLocation } = useLocationResolver({
    initialLocation: initialLocation || userLocation,
    autoResolve:
      !isUnrestricted && !searchTerm && searchParams.get("distance") !== "any" && initialLocation?.source !== "manual",
  });

  // Pagination state. Two disjoint cursor schemes coexist because the two fetch
  // paths are mutually exclusive per session:
  //   - nearbyCursor: keyset (distance, id) for location-mode
  //   - productsCursor: integer id for non-location mode
  // Only one is ever active depending on effectiveIsLocationFiltered.
  const [extraProducts, setExtraProducts] = useState<InitialProductStateType[]>([]);
  const [hasMore, setHasMore] = useState(initialHasMore);
  // Held as the opaque wire form so a value can be handed straight back to
  // the route. The server-rendered cursor arrives as an object and is encoded
  // once, here, rather than keeping a union of "object from the server" and
  // "string from the client" and branching on which is which at every use.
  const [nearbyCursor, setNearbyCursor] = useState<string | null>(() =>
    encodeNearbyCursor(typeof initialNextCursor === "object" ? initialNextCursor : null),
  );
  const [productsCursor, setProductsCursor] = useState<number | null>(
    isLocationFiltered ? null : (initialNextCursor as unknown as number | null),
  );
  const [isFetchingMore, setIsFetchingMore] = useState(false);
  const [paginationFailed, setPaginationFailed] = useState(false);
  // Track location and the radius actually queried. `queryRadius` is the tab's
  // radius for the life of the tab; keeping it in a ref avoids stale closures
  // inside handleLoadMore without adding it to the dependency array on every
  // render.
  const locationRef = useRef<{
    lat: number;
    lng: number;
    queryRadius: number;
  } | null>(
    isLocationFiltered && searchParams.has("lat") && searchParams.has("lng")
      ? {
          lat: Number.parseFloat(searchParams.get("lat") as string),
          lng: Number.parseFloat(searchParams.get("lng") as string),
          queryRadius: radiusMeters,
        }
      : initialLocation
        ? {
            lat: initialLocation.latitude,
            lng: initialLocation.longitude,
            queryRadius: radiusMeters,
          }
        : null,
  );
  // Whether a location-filtered feed is confirmed on screen (even an empty
  // one), tracked in a ref so the offline-hydration branch inside
  // `fetchNearby` reads the live value without capturing a stale one: a failed
  // refetch must never swap a confirmed feed for an older cache — it only
  // fills a tab that has none.
  const visibleFeedRef = useRef(false);
  // The SSR feed seeds the offline snapshot exactly once, so the common
  // cookie-location visitor (who never runs a client fetch) still has a
  // last-known page and radius to fall back to.
  const feedSeededRef = useRef(false);

  // Prefer client-fetched nearby posts when GPS or IP resolution upgrades the location
  const effectiveNearbyPosts = isClientLocationFiltered ? clientNearbyPosts : nearbyPosts;
  const effectiveIsLocationFiltered = isLocationFiltered || isClientLocationFiltered;
  const initialFetchFailed = initialLoadFailed && !isClientLocationFiltered;

  const baseProducts =
    effectiveIsLocationFiltered && effectiveNearbyPosts
      ? (effectiveNearbyPosts as unknown as InitialProductStateType[])
      : initialProducts;

  // Combine base products with extra pages loaded via infinite scroll
  const products = [...baseProducts, ...extraProducts];

  // Fetch nearby posts from the read route (no server re-render).
  //
  // This is a GET read. Keeping it off the Server Action path matters because
  // proxy.ts's 30/minute mutation limiter has no route filter: location-mode
  // infinite scroll would otherwise exhaust the bucket real writes share.
  const fetchNearby = useCallback(
    async (lat: number, lng: number, radius: number, postType: string, country?: string | null) => {
      setIsFetchingNearby(true);
      try {
        // A location-scoped tab stays location-scoped within the requested
        // radius: an empty nearby result renders the empty state instead of
        // silently widening the search or replacing the tab with the global
        // feed. The response's radius is the server's actual radius.
        const result = await requestNearbyListings({
          lat,
          lng,
          radius,
          postType,
          cursor: null,
        });
        if (result.success) {
          setClientNearbyPosts(result.data);
          setIsClientLocationFiltered(true);
          const appliedRadius = Number.isFinite(result.radius) ? result.radius : radius;
          // GPS coordinates can arrive without a country. If the radius came
          // from the SSR location, keep that location's country for the unit
          // instead of losing it on the upgrade.
          setDisplayedSearch({
            radiusMeters: appliedRadius,
            country: country ?? initialLocation?.country ?? null,
          });
          setHasMore(result.hasMore);
          setNearbyCursor(result.nextCursor);
          setProductsCursor(null);
          setExtraProducts([]);
          locationRef.current = { lat, lng, queryRadius: appliedRadius };
          saveNearbyFeedSnapshot({
            productType: postType,
            lat,
            lng,
            radiusMeters: appliedRadius,
            country: country ?? initialLocation?.country ?? null,
            posts: result.data,
            hasMore: result.hasMore,
            nextCursor: result.nextCursor,
          });
        } else if (typeof navigator !== "undefined" && !navigator.onLine && !visibleFeedRef.current) {
          // Offline: the live geofence read never landed. Restore the last
          // confirmed page — items plus the radius it was searched at —
          // instead of leaving the tab on a false empty state.
          const snapshot = readNearbyFeedSnapshot(postType);
          if (snapshot) {
            setClientNearbyPosts(snapshot.posts);
            setIsClientLocationFiltered(true);
            setDisplayedSearch({
              radiusMeters: snapshot.radiusMeters,
              country: snapshot.country,
            });
            setHasMore(snapshot.hasMore);
            setNearbyCursor(snapshot.nextCursor);
            setProductsCursor(null);
            setExtraProducts([]);
            locationRef.current = {
              lat: snapshot.lat,
              lng: snapshot.lng,
              queryRadius: snapshot.radiusMeters,
            };
          }
        }
      } finally {
        setIsFetchingNearby(false);
      }
    },
    [initialLocation?.country],
  );
  // Publish the radius/country the tab actually uses so the header search
  // control shows the same figure. Cleared when the listing tab unmounts.
  useEffect(() => {
    if (!effectiveIsLocationFiltered) {
      setTabSearch?.(null);
      return;
    }
    setTabSearch?.(displayedSearch);
    return () => setTabSearch?.(null);
  }, [effectiveIsLocationFiltered, displayedSearch, setTabSearch]);

  // Mirror "a confirmed feed is on screen" for the offline-hydration branch.
  // A failed SSR shell is not a confirmed feed: an offline client fetch should
  // still be allowed to fill it from the cache.
  useEffect(() => {
    visibleFeedRef.current = effectiveIsLocationFiltered && !initialFetchFailed;
  }, [effectiveIsLocationFiltered, initialFetchFailed]);

  // Seed the offline snapshot from the server-rendered geofence feed: with a
  // cookie location the tab never runs a client fetch, so without this the
  // cache would only ever hold pages fetched after a GPS upgrade.
  useEffect(() => {
    if (feedSeededRef.current) return;
    if (!isLocationFiltered || !nearbyPosts) return;
    // A failed SSR read confirms nothing; seeding from it would claim an
    // empty last-known feed the server never actually confirmed.
    if (initialLoadFailed) return;
    const seed = locationRef.current;
    if (!seed) return;
    feedSeededRef.current = true;
    saveNearbyFeedSnapshot({
      productType,
      lat: seed.lat,
      lng: seed.lng,
      radiusMeters,
      country: initialLocation?.country ?? null,
      posts: nearbyPosts,
      hasMore: initialHasMore ?? false,
      nextCursor: encodeNearbyCursor(typeof initialNextCursor === "object" ? initialNextCursor : null),
    });
  }, [
    isLocationFiltered,
    nearbyPosts,
    productType,
    radiusMeters,
    initialLocation?.country,
    initialHasMore,
    initialNextCursor,
    initialLoadFailed,
  ]);

  const effectiveHasMore = hasMore && !paginationFailed && !initialFetchFailed;

  /**
   * Append newly fetched nearby posts, deduping by id against everything
   * already shown (base + extras). Returns nothing; updates extraProducts.
   */
  const appendDeduped = useCallback(
    (incoming: NearbyPost[]) => {
      setExtraProducts((prev) => {
        const existingIds = new Set([...baseProducts, ...prev].map((p) => p.id));
        const newProducts = (incoming as unknown as InitialProductStateType[]).filter((p) => !existingIds.has(p.id));
        return [...prev, ...newProducts];
      });
    },
    [baseProducts],
  );

  /**
   * Load more products (infinite scroll).
   *
   * Location mode pages forward over (distance_meters, id) within the tab's
   * requested radius. When that radius is drained the local feed ends; it is
   * never widened to surface farther items.
   */
  const handleLoadMore = useCallback(async () => {
    if (isFetchingMore) return;
    setPaginationFailed(false);

    // Location mode: keyset pagination within the requested radius.
    if (effectiveIsLocationFiltered && locationRef.current) {
      // Page forward only within the requested radius. A drained tier is the
      // end of a local feed; widening it would show items outside the radius.
      if (!hasMore || nearbyCursor === null) {
        setHasMore(false);
        return;
      }

      setIsFetchingMore(true);
      try {
        const { lat, lng, queryRadius } = locationRef.current;
        const result = await requestNearbyListings({
          lat,
          lng,
          radius: queryRadius,
          postType: productType,
          searchTerm,
          cursor: nearbyCursor,
        });

        if (result.success) {
          if (result.data.length > 0) {
            appendDeduped(result.data);
          }
          setHasMore(result.hasMore);
          setNearbyCursor(result.nextCursor);
        } else {
          setPaginationFailed(true);
        }
      } catch {
        setPaginationFailed(true);
      } finally {
        setIsFetchingMore(false);
      }
      return;
    }

    // Non-location mode: id-based keyset pagination (separate cursor scheme).
    if (hasMore && productsCursor !== null) {
      setIsFetchingMore(true);
      try {
        const result = await requestListingPage(productType, productsCursor, searchTerm);
        if (result.success) {
          setExtraProducts((prev) => {
            const existingIds = new Set([...baseProducts, ...prev].map((p) => p.id));
            const newProducts = result.data.filter((p) => !existingIds.has(p.id));
            return [...prev, ...newProducts];
          });
          setHasMore(result.hasMore);
          setProductsCursor(result.nextCursor);
        } else {
          setPaginationFailed(true);
        }
      } catch {
        setPaginationFailed(true);
      } finally {
        setIsFetchingMore(false);
      }
    }
  }, [
    isFetchingMore,
    hasMore,
    nearbyCursor,
    productsCursor,
    effectiveIsLocationFiltered,
    productType,
    searchTerm,
    baseProducts,
    appendDeduped,
  ]);

  // Automatically sanitize legacy hardcoded Berlin coordinates from URL on mount
  useEffect(() => {
    if (typeof window === "undefined") return;
    const urlLat = searchParams.get("lat");
    const urlLng = searchParams.get("lng");
    if (urlLat && urlLng) {
      const latNum = Number.parseFloat(urlLat);
      const lngNum = Number.parseFloat(urlLng);
      if (isLegacyHardcodedCoordinates(latNum, lngNum)) {
        const newParams = new URLSearchParams(searchParams.toString());
        newParams.delete("lat");
        newParams.delete("lng");
        newParams.delete("radius");
        const query = newParams.toString();
        window.history.replaceState({}, "", query ? `?${query}` : window.location.pathname);
      }
    }
  }, [searchParams]);

  const initialFeedAttemptRef = useRef<string | null>(null);
  const initialFeedKey = `${productType}:${searchTerm}`;
  useEffect(() => {
    if (!isUnrestricted && searchParams.get("distance") !== "any") return;
    if (initialProducts.length > 0 || initialLoadFailed) return;
    if (isLocationFiltered || initialFeedAttemptRef.current === initialFeedKey) return;
    initialFeedAttemptRef.current = initialFeedKey;

    let cancelled = false;
    setIsFetchingInitial(true);
    void requestListingPage(productType, null, searchTerm)
      .then((result) => {
        if (cancelled) return;
        if (!result.success) {
          setInitialRefetchFailed(true);
          return;
        }
        setInitialRefetchFailed(false);
        setExtraProducts(result.data);
        setProductsCursor(result.nextCursor);
        setHasMore(result.hasMore);
      })
      .finally(() => {
        if (!cancelled) setIsFetchingInitial(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    isUnrestricted,
    searchParams,
    initialProducts.length,
    initialLoadFailed,
    isLocationFiltered,
    productType,
    searchTerm,
    initialFeedKey,
  ]);

  const lastAttemptRef = useRef<string | null>(null);
  // Synchronize resolved location changes to the feed
  useEffect(() => {
    if (isUnrestricted || searchTerm || searchParams.get("distance") === "any") return;
    if (initialLocation?.source === "manual") return;
    if (!resolvedLocation) return;

    // The tab's radius is authoritative. A stale 5 km value left in the global
    // UI store must not silently replace a 40 km tab on a client refetch.
    // If the client resolved a different country than SSR, re-derive only the
    // regional default; an explicit or profile radius is preserved exactly.
    const radius = resolveClientRadiusMeters({
      country: resolvedLocation.country,
      source: radiusSource,
      fallbackMeters: radiusMeters,
      initialCountry: initialLocation?.country,
    });
    const currentLat = locationRef.current?.lat;
    const currentLng = locationRef.current?.lng;

    const isSameLocation =
      currentLat !== undefined &&
      currentLng !== undefined &&
      Math.abs(currentLat - resolvedLocation.latitude) < 0.0001 &&
      Math.abs(currentLng - resolvedLocation.longitude) < 0.0001;

    // Skip refetching if already showing nearby posts for this location
    if (isSameLocation && effectiveIsLocationFiltered) {
      return;
    }

    // One attempt per location: an empty local feed must not trigger a refetch loop.
    const attemptKey = `${productType}:${resolvedLocation.latitude}:${resolvedLocation.longitude}:${radius}`;
    if (lastAttemptRef.current === attemptKey) return;
    const timer = setTimeout(() => {
      lastAttemptRef.current = attemptKey;
      fetchNearby(resolvedLocation.latitude, resolvedLocation.longitude, radius, productType, resolvedLocation.country);
    }, 0);
    return () => clearTimeout(timer);
  }, [
    isUnrestricted,
    resolvedLocation,
    searchTerm,
    searchParams,
    radiusMeters,
    radiusSource,
    fetchNearby,
    productType,
    effectiveIsLocationFiltered,
    initialLocation?.source,
    initialLocation?.country,
  ]);

  const handleClearSearch = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("key_word");
    params.delete("q");
    const query = params.toString();
    router.push(query ? `${window.location.pathname}?${query}` : window.location.pathname);
  }, [searchParams, router]);

  const isEmpty =
    !initialFetchFailed &&
    !initialRefetchFailed &&
    !paginationFailed &&
    products.length === 0 &&
    !isFetchingNearby &&
    !isFetchingInitial &&
    !isFetchingMore &&
    !hasMore;

  return (
    <>
      <NavigateButtons title="Show map" />
      <ProductGrid
        products={products}
        isLoading={isFetchingNearby || isFetchingInitial}
        onLoadMore={handleLoadMore}
        isFetchingMore={isFetchingMore}
        hasMore={effectiveHasMore}
      />
      {(initialFetchFailed || initialRefetchFailed || paginationFailed) && (
        <div role="alert" className="flex flex-col items-center gap-3 px-4 py-8">
          <p className="text-muted-foreground">{t("something_went_wrong")}</p>
          <Button
            variant="outline"
            onClick={() => {
              if (initialFetchFailed) router.refresh();
              else if (initialRefetchFailed) window.location.reload();
              else void handleLoadMore();
            }}
          >
            {t("try_again")}
          </Button>
        </div>
      )}
      {isEmpty && (
        <EmptyListingState
          productType={productType}
          searchTerm={searchTerm}
          isLocationFiltered={effectiveIsLocationFiltered}
          radiusMeters={displayedSearch.radiusMeters}
          locale={locale}
          country={displayedSearch.country ?? undefined}
          onClearSearch={searchTerm ? handleClearSearch : undefined}
        />
      )}
    </>
  );
}

export default HomeClient;
