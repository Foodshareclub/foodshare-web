"use client";

/**
 * Map Client Component - Handles full-viewport interactive Leaflet map rendering.
 * Receives pre-fetched locations and user location from Server Component,
 * then dynamically loads markers on pan/zoom via ViewportLoader.
 */

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import React, { useCallback, useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
import "@/components/leaflet/leaflet.css";

import Navbar from "@/components/header/navbar/Navbar";
import { MapListingCard, MapPreviewCard } from "@/components/map/MapListingCard";
import { MapStatusOverlay } from "@/components/map/MapStatusOverlay";
import NavigateButtons from "@/components/navigateButtons/NavigateButtons";
import { useDefaultMapCenter } from "@/hooks/useDefaultMapCenter";
import { useMapPosition } from "@/hooks/useMapPosition";
import { useMapZoom } from "@/hooks/useMapZoom";
import { createClusterIcon, createPillMarkerIcon, useUserLocationIcon } from "@/hooks/useMarkerIcon";
import { useWebGLRenderer } from "@/hooks/useWebGLRenderer";
import { MAP_CONFIG } from "@/lib/config";
import type { AuthUser } from "@/lib/data/auth";
import type { Coordinates as StoreCoordinates } from "@/store/zustand/useUIStore";
import { type LocationType, getCoordinates } from "@/types/product.types";
import type L from "leaflet";
import { MapPin, Maximize2, ZoomOut } from "lucide-react";
import { useTranslations } from "next-intl";

const MAP_LIST_TEXT = {
  listingSingular: "listing",
  listingPlural: "listings",
  inArea: "in this area",
  fitMap: "Fit map",
  fitMapAria: "Fit all visible listings on the map",
  emptyTitle: "No listings in this map area",
  emptyBody: "Zoom out or pan the map to explore nearby food and community shares.",
  zoomOut: "Zoom out to search wider",
} as const;

// Dynamic imports for Leaflet components (SSR: false is critical!)
const MapContainer = dynamic(() => import("react-leaflet").then((mod) => mod.MapContainer), {
  ssr: false,
});

const TileLayer = dynamic(() => import("react-leaflet").then((mod) => mod.TileLayer), {
  ssr: false,
});

const Marker = dynamic(() => import("react-leaflet").then((mod) => mod.Marker), { ssr: false });

const MarkerClusterGroup = dynamic(() => import("react-leaflet-cluster"), {
  ssr: false,
});

// Import other map components dynamically
const MapViewController = dynamic(
  () => import("@/components/leaflet/MapViewController").then((mod) => ({ default: mod.default })),
  { ssr: false },
);

const ZoomTracker = dynamic(
  () => import("@/components/leaflet/ZoomTracker").then((mod) => ({ default: mod.default })),
  { ssr: false },
);

const MapPositionTracker = dynamic(
  () => import("@/components/leaflet/MapPositionTracker").then((mod) => ({ default: mod.default })),
  { ssr: false },
);

const SearchMenu = dynamic(
  () => import("@/components/leaflet/SearchMenu").then((mod) => ({ default: mod.SearchMenu })),
  { ssr: false },
);

const UserLocationMarker = dynamic(() => import("@/components/leaflet/UserLocationMarker"), {
  ssr: false,
});

const ViewportLoader = dynamic(() => import("@/components/leaflet/ViewportLoader"), { ssr: false });

const MapRefBinder = dynamic(
  () =>
    import("react-leaflet").then(({ useMap }) => ({
      default: function MapRefBinder({
        onReady,
        onBackgroundClick,
      }: {
        onReady: (map: L.Map) => void;
        onBackgroundClick: () => void;
      }) {
        const map = useMap();
        useEffect(() => {
          onReady(map);
          map.on("click", onBackgroundClick);
          return () => {
            map.off("click", onBackgroundClick);
          };
        }, [map, onReady, onBackgroundClick]);
        return null;
      },
    })),
  { ssr: false },
);

interface MapClientProps {
  type: string;
  initialLocations: LocationType[];
  initialLocation?: StoreCoordinates | null;
  user: AuthUser | null;
  /** Effective search radius in meters (the radius setting), drives the map zoom */
  radiusMeters?: number;
}

export function MapClient({ type, initialLocations, initialLocation = null, user, radiusMeters }: MapClientProps) {
  const router = useRouter();
  const t = useTranslations();

  // State to track if component is mounted (for SSR safety)
  const [mounted, setMounted] = useState(false);
  // Generate unique map container key per mount and category to prevent React DOM node reuse
  const [mapKey, setMapKey] = useState(() => `map-${type}-${Date.now()}`);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const autoFittedRef = useRef(false);
  const [isMapReady, setIsMapReady] = useState(false);

  useEffect(() => {
    setMapKey(`map-${type}-${Date.now()}`);
    autoFittedRef.current = false;
    setIsMapReady(false);
  }, [type]);

  // Locations state - initialized with server data, updated by ViewportLoader
  const [locations, setLocations] = useState<LocationType[]>(initialLocations);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(initialLocations.length > 0);
  const [isFetchingLocations, setIsFetchingLocations] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const prevTypeRef = useRef(type);

  // Sync locations ONLY when category changes or non-empty SSR locations arrive
  useEffect(() => {
    if (prevTypeRef.current !== type) {
      prevTypeRef.current = type;
      setLocations(initialLocations);
      setHasLoadedOnce(initialLocations.length > 0);
      setLoadError(false);
      return;
    }
    if (initialLocations.length > 0) {
      setLocations(initialLocations);
      setHasLoadedOnce(true);
    }
  }, [type, initialLocations]);

  // Viewport-based loading callbacks
  const handleLocationsLoaded = useCallback((newLocations: LocationType[]) => {
    setLocations(newLocations);
    setHasLoadedOnce(true);
  }, []);

  const handleLoadingChange = useCallback((loading: boolean) => {
    setIsFetchingLocations(loading);
  }, []);

  const handleErrorChange = useCallback((hasError: boolean) => {
    setLoadError(hasError);
  }, []);

  const handleMapReady = useCallback((map: L.Map) => {
    mapInstanceRef.current = map;
    setIsMapReady(true);
  }, []);

  const handleZoomOutWider = useCallback(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const currentZoom = map.getZoom();
    map.setZoom(Math.max(2, currentZoom - 3));
  }, []);

  const handleFitMarkers = useCallback(() => {
    const map = mapInstanceRef.current;
    if (!map || locations.length === 0) return;
    const points = locations
      .map((item) => getCoordinates(item))
      .filter((coords): coords is { lat: number; lng: number } => coords !== null)
      .map((c) => [c.lat, c.lng] as [number, number]);
    if (points.length === 0) return;
    if (points.length === 1) {
      map.flyTo(points[0], Math.max(map.getZoom(), 14), { duration: 0.6 });
      return;
    }
    map.fitBounds(points, { padding: [56, 56], maxZoom: 15, animate: true });
  }, [locations]);

  const handleRetryLoad = useCallback(() => {
    setLoadError(false);
    setRetryKey((k) => k + 1);
  }, []);

  // Auth state from user prop
  const isAuth = !!user;
  const userId = user?.id || "";
  const profile = user?.profile;

  // Navbar handlers
  const handleRouteChange = useCallback(
    (route: string) => {
      router.push(`/map/${route}`);
    },
    [router],
  );

  const handleProductTypeChange = useCallback(
    (newType: string) => {
      // Navigate to new map type - Server Component will refetch
      router.push(`/map/${newType}`);
    },
    [router],
  );

  // Selection & hover state shared between list cards and map pins
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const selectedItem = locations.find((item) => item.id === selectedId) ?? null;

  const handleSelect = useCallback((id: number) => {
    setSelectedId(id);
    if (typeof document !== "undefined") {
      const card = document.getElementById(`map-card-${id}`);
      if (card) {
        const reduced =
          typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        card.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
      }
    }
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedId(null);
  }, []);

  // Dismiss preview card cleanly with Escape key
  useEffect(() => {
    if (selectedId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedId]);

  // Custom marker icons
  const userMarker = useUserLocationIcon();

  // WebGL-accelerated renderer for ultra-fast marker rendering
  const webglRenderer = useWebGLRenderer({ padding: 0.5, tolerance: 0 });

  // Dynamic map center based on server location / user store / permissions / IP
  const { center: dynamicCenter, isLoading: isCenterLoading, isUserLocation } = useDefaultMapCenter(initialLocation);

  // Map position persistence - remembers where user was on each category
  const { savedPosition, savePosition, hasSavedPosition } = useMapPosition({
    category: type,
    defaultCenter: dynamicCenter,
    defaultZoom: 13,
  });

  // Set mounted state for SSR safety and ensure container clean slate
  useEffect(() => {
    setMounted(true);
    return () => {
      // Clear any dangling _leaflet_id on unmount to avoid "Map container is being reused" on soft reload
      const containers = document.querySelectorAll(".leaflet-container");
      containers.forEach((el) => {
        delete (el as unknown as { _leaflet_id?: number })._leaflet_id;
      });
    };
  }, []);

  // Map center priority: Saved position > User's ACTUAL location > Nearby products > Dynamic IP location
  const hasLocations = locations.length > 0;

  // Helper to get coordinates from first location
  const getFirstLocationCoords = () => {
    if (!hasLocations || !locations[0]) return null;
    const coords = getCoordinates(locations[0]);
    return coords ? ([coords.lat, coords.lng] as [number, number]) : null;
  };

  const mapCenter: [number, number] =
    hasSavedPosition && savedPosition
      ? savedPosition.center // User's last valid position for this category
      : isUserLocation
        ? dynamicCenter // User's real GPS location
        : dynamicCenter[0] !== 20.0 || dynamicCenter[1] !== 0.0
          ? dynamicCenter // Resolved dynamic IP / cookie location (e.g. Sacramento)
          : getFirstLocationCoords() || dynamicCenter;

  // Smart zoom management with caching and best practices
  const { zoom: mapZoom, updateZoom } = useMapZoom({
    isUserLocation: isUserLocation && !hasSavedPosition, // Don't auto-zoom if we have saved position
    hasProducts: hasLocations,
    productCount: locations.length,
  });

  // Use saved zoom if available, otherwise use smart zoom
  const finalZoom = hasSavedPosition && savedPosition ? savedPosition.zoom : mapZoom;

  // Auto-fit markers when falling back to neutral world view so pins are immediately visible
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!isMapReady || !map || hasSavedPosition || autoFittedRef.current || locations.length === 0) return;
    const isNeutralFallback = dynamicCenter[0] === 20.0 && dynamicCenter[1] === 0.0;
    if (!isNeutralFallback && map.getZoom() > 4) return;
    const points = locations
      .map((item) => getCoordinates(item))
      .filter((coords): coords is { lat: number; lng: number } => coords !== null)
      .map((c) => [c.lat, c.lng] as [number, number]);
    if (points.length === 0) return;
    autoFittedRef.current = true;
    if (points.length === 1) {
      map.setView(points[0], 13, { animate: false });
    } else {
      map.fitBounds(points, { padding: [56, 56], maxZoom: 14, animate: false });
    }
  }, [isMapReady, locations, dynamicCenter, hasSavedPosition]);

  // Don't render map until mounted (SSR safety)
  if (!mounted) {
    return (
      <div data-map-page className="flex flex-1 min-h-0 h-full w-full flex-col overflow-hidden bg-background">
        <Navbar
          userId={userId}
          isAuth={isAuth}
          productType={type}
          onRouteChange={handleRouteChange}
          onProductTypeChange={handleProductTypeChange}
          imgUrl={profile?.avatar_url || ""}
          firstName={profile?.first_name || ""}
          secondName={profile?.second_name || ""}
          email={profile?.email || ""}
          signalOfNewMessage={[]}
          mapMode={true}
        />
        <div className="relative flex-1 min-h-0 w-full isolate">
          <div className="absolute inset-0 animate-pulse bg-muted flex items-center justify-center">
            <div className="text-center">
              <MapPin className="mx-auto mb-3 size-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-muted-foreground">{t("loading")}</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-map-page className="flex flex-1 min-h-0 h-full w-full flex-col overflow-hidden bg-background">
      <Navbar
        userId={userId}
        isAuth={isAuth}
        productType={type}
        onRouteChange={handleRouteChange}
        onProductTypeChange={handleProductTypeChange}
        imgUrl={profile?.avatar_url || ""}
        firstName={profile?.first_name || ""}
        secondName={profile?.second_name || ""}
        email={profile?.email || ""}
        signalOfNewMessage={[]}
        mapMode={true}
      />
      <div className="flex flex-1 min-h-0 w-full flex-col lg:grid lg:grid-cols-[minmax(0,55%)_minmax(0,45%)]">
        {/* Desktop browse list synced with map pins */}
        <section
          aria-label={MAP_LIST_TEXT.inArea}
          className="hidden min-h-0 flex-col border-e border-border/70 bg-background lg:flex"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/60 px-6 py-3">
            <p className="text-sm font-semibold text-foreground">
              {hasLocations
                ? `${locations.length} ${locations.length === 1 ? MAP_LIST_TEXT.listingSingular : MAP_LIST_TEXT.listingPlural} ${MAP_LIST_TEXT.inArea}`
                : isFetchingLocations
                  ? t("loading")
                  : MAP_LIST_TEXT.emptyTitle}
            </p>
            {hasLocations && (
              <button
                type="button"
                onClick={handleFitMarkers}
                aria-label={MAP_LIST_TEXT.fitMapAria}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted cursor-pointer"
              >
                <Maximize2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{MAP_LIST_TEXT.fitMap}</span>
              </button>
            )}
          </div>

          <div className="scroll-fade-y min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5 @container/maplist">
            {hasLocations ? (
              <ul className="grid grid-cols-1 gap-x-5 gap-y-7 pb-20 @[520px]/maplist:grid-cols-2">
                {locations.map((item) => (
                  <li key={item.id}>
                    <MapListingCard
                      item={item}
                      productType={type}
                      selected={item.id === selectedId}
                      highlighted={item.id === highlightedId}
                      onHover={setHighlightedId}
                    />
                  </li>
                ))}
              </ul>
            ) : !hasLoadedOnce || isFetchingLocations ? (
              <div className="grid grid-cols-1 gap-x-5 gap-y-7 @[520px]/maplist:grid-cols-2">
                {["sk-1", "sk-2", "sk-3", "sk-4"].map((key) => (
                  <div key={key} className="space-y-2.5 animate-pulse">
                    <div className="aspect-[20/19] sm:aspect-[4/3] w-full rounded-2xl bg-muted" />
                    <div className="h-4 w-2/3 rounded-md bg-muted" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex min-h-[320px] flex-col items-center justify-center px-4 text-center">
                <MapPin className="mb-3 size-9 text-muted-foreground" aria-hidden="true" />
                <p className="text-base font-semibold text-foreground">{MAP_LIST_TEXT.emptyTitle}</p>
                <p className="mt-1 max-w-sm text-sm text-muted-foreground">{MAP_LIST_TEXT.emptyBody}</p>
                <button
                  type="button"
                  onClick={handleZoomOutWider}
                  className="mt-4 inline-flex min-h-10 items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 cursor-pointer"
                >
                  <ZoomOut className="size-4" aria-hidden="true" />
                  <span>{MAP_LIST_TEXT.zoomOut}</span>
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Interactive Leaflet map pane */}
        <div className="relative flex-1 min-h-0 h-full w-full isolate contain-layout contain-style contain-paint">
          <div className="absolute inset-0">
            {/* Show loading skeleton while determining map center */}
            {isCenterLoading ? (
              <div className="h-full w-full animate-pulse bg-muted flex items-center justify-center">
                <div className="text-center">
                  <MapPin className="mx-auto mb-3 size-10 text-muted-foreground" aria-hidden="true" />
                  <p className="text-muted-foreground">{t("loading")}</p>
                </div>
              </div>
            ) : (
              <MapContainer
                key={mapKey}
                style={{
                  height: "100%",
                  width: "100%",
                  zIndex: 0,
                  transform: "translate3d(0, 0, 0)",
                  willChange: "transform",
                }}
                center={mapCenter}
                zoom={finalZoom}
                scrollWheelZoom={true}
                zoomControl={true}
                attributionControl={false}
                zoomAnimation={true}
                fadeAnimation={true}
                markerZoomAnimation={true}
                renderer={webglRenderer} // WebGL-accelerated rendering
              >
                <MapRefBinder onReady={handleMapReady} onBackgroundClick={handleClearSelection} />

                {/* Dynamic view controller - updates center/zoom ONCE on initial load */}
                <MapViewController
                  center={mapCenter}
                  zoom={finalZoom}
                  isUserLocation={isUserLocation && !hasSavedPosition}
                />

                {/* Track user zoom changes and cache preferences */}
                <ZoomTracker onZoomChange={updateZoom} />

                {/* Track map position changes and save for next visit */}
                <MapPositionTracker category={type} onPositionChange={savePosition} />

                <SearchMenu />

                {/* Viewport-based location loading - fetches markers as user pans/zooms */}
                <ViewportLoader
                  productType={type}
                  onLocationsLoaded={handleLocationsLoaded}
                  onLoadingChange={handleLoadingChange}
                  onErrorChange={handleErrorChange}
                  retryKey={retryKey}
                />

                {/* Map Tiles (OSM by default, CARTO Voyager when API key is provided) */}
                <TileLayer
                  url={MAP_CONFIG.tileUrl}
                  attribution={MAP_CONFIG.tileAttribution}
                  maxZoom={19}
                  minZoom={2}
                  tileSize={256}
                  updateWhenIdle={true}
                  updateWhenZooming={false}
                  keepBuffer={4}
                  maxNativeZoom={19}
                  crossOrigin={true}
                  className="gpu-accelerated-tiles"
                />

                <UserLocationMarker icon={userMarker} />

                {hasLocations ? (
                  <MarkerClusterGroup
                    chunkedLoading
                    maxClusterRadius={55}
                    spiderfyOnMaxZoom={true}
                    spiderfyDistanceMultiplier={1.6}
                    showCoverageOnHover={false}
                    animate={true}
                    animateAddingMarkers={true}
                    removeOutsideVisibleBounds={true} // Viewport culling
                    iconCreateFunction={(cluster: { getChildCount: () => number }) => {
                      return createClusterIcon(cluster.getChildCount());
                    }}
                  >
                    {locations
                      .map((item, index) => {
                        const coords = getCoordinates(item);
                        if (!coords) return null;

                        const state =
                          item.id === selectedId ? "selected" : item.id === highlightedId ? "hovered" : "default";
                        return (
                          <Marker
                            icon={createPillMarkerIcon(item.post_name, state)}
                            key={`marker-${item.id}-${index}`}
                            position={[coords.lat, coords.lng]}
                            title={item.post_name}
                            zIndexOffset={state === "default" ? 0 : 1000}
                            // Marker hover is CSS-only: swapping the icon on mouseover replaces
                            // its element and swallows the click.
                            eventHandlers={{ click: () => handleSelect(item.id) }}
                          />
                        );
                      })
                      .filter(Boolean)}
                  </MarkerClusterGroup>
                ) : null}
              </MapContainer>
            )}
          </div>

          {!isCenterLoading && (
            <MapStatusOverlay
              type={type}
              locationsCount={locations.length}
              hasLocations={hasLocations}
              hasLoadedOnce={hasLoadedOnce}
              isFetchingLocations={isFetchingLocations}
              loadError={loadError}
              canReturnToArea={dynamicCenter[0] !== 20.0 || dynamicCenter[1] !== 0.0}
              onRetry={handleRetryLoad}
              onFitMarkers={handleFitMarkers}
              onZoomOutWider={handleZoomOutWider}
              onReturnToArea={() => mapInstanceRef.current?.flyTo(dynamicCenter, 12, { duration: 0.7 })}
            />
          )}
        </div>
      </div>

      {/* Selected-marker floating preview card (mobile/tablet) */}
      {selectedItem && (
        <div className="fixed inset-x-4 bottom-[calc(max(1.5rem,env(safe-area-inset-bottom))+4.5rem)] z-40 sm:inset-x-auto sm:start-6 sm:bottom-8 sm:w-96 lg:hidden">
          <MapPreviewCard item={selectedItem} productType={type} onClose={() => setSelectedId(null)} />
        </div>
      )}

      {/* Floating pill back to listings grid (mobile/tablet; desktop shows split list pane) */}
      <div className="lg:hidden">
        <NavigateButtons navigateTo={type === "all" ? "food" : type} title="Show listings" />
      </div>
    </div>
  );
}

export default MapClient;
