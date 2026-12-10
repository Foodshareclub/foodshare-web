"use client";

/**
 * Leaflet Component
 * Beautiful map view for product detail pages
 * Receives product as props from parent component (no Redux)
 */

import type React from "react";
import { useMemo } from "react";
import { Circle, MapContainer, Marker, Popup, TileLayer } from "react-leaflet";
import "./leaflet.css";
import "./leaflet-glass.css";
import "leaflet/dist/leaflet.css";
import { DETAIL_LABELS, getSafeDisplayCoordinates } from "@/app/food/[id]/listing-detail-helpers";
import { standardizeDisplayAddress } from "@/lib/address-standardizer";
import { MAP_CONFIG } from "@/lib/config";
import type { InitialProductStateType } from "@/types/product.types";
import { DivIcon } from "leaflet";
import L from "leaflet";
import { MapPin, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";

// Use Canvas renderer for GPU acceleration
const _canvasRenderer = L.canvas({ padding: 0.5 });

type LeafletProps = {
  /** Product data passed from parent component */
  product?: InitialProductStateType | null;
};

const Leaflet: React.FC<LeafletProps> = ({ product }) => {
  const oneProduct = product;
  const defaultZoom = 15;
  const t = useTranslations();

  // Create a beautiful custom marker with pulse animation
  const customMarker = useMemo(
    () =>
      new DivIcon({
        className: "custom-map-marker",
        html: `
          <div class="marker-pin-container">
            <div class="marker-pulse"></div>
            <div class="marker-pin">
              <div class="marker-pin-inner"></div>
            </div>
          </div>
        `,
        iconSize: [40, 40],
        iconAnchor: [20, 40],
        popupAnchor: [0, -40],
      }),
    [],
  );

  if (!oneProduct) {
    return (
      <div className="h-full min-h-[300px] bg-muted flex items-center justify-center">
        <div className="text-center">
          <MapPin className="mx-auto mb-4 size-12 text-muted-foreground" aria-hidden="true" />
          <p className="text-muted-foreground text-sm">Loading map...</p>
        </div>
      </div>
    );
  }

  // Resolve exact public vs deterministically approximated coordinates via shared helper
  const safeCoords = getSafeDisplayCoordinates(oneProduct);
  if (!safeCoords) {
    return (
      <div className="flex h-full min-h-[340px] items-center justify-center bg-muted">
        <div className="text-center">
          <MapPin className="mx-auto mb-3 size-10 text-muted-foreground" aria-hidden="true" />
          <p className="text-muted-foreground text-sm">Location not available</p>
        </div>
      </div>
    );
  }

  const exactLocation = safeCoords.isExact;
  const position: [number, number] = [safeCoords.lat, safeCoords.lng];
  const popupAddress = standardizeDisplayAddress(oneProduct.post_stripped_address || oneProduct.post_address);

  return (
    <div className="relative h-full w-full" style={{ transform: "translateZ(0)", willChange: "transform" }}>
      {/* Map Container */}
      <MapContainer
        style={{
          height: "100%",
          minHeight: "340px",
          transform: "translateZ(0)",
          willChange: "transform",
        }}
        center={position}
        zoom={defaultZoom}
        preferCanvas={true}
        zoomControl={true}
        scrollWheelZoom={false}
      >
        {/* Map Tiles (OSM by default, CARTO Voyager when API key is provided) */}
        <TileLayer
          url={MAP_CONFIG.tileUrl}
          attribution={MAP_CONFIG.tileAttribution}
          maxZoom={19}
          updateWhenIdle={true}
          updateWhenZooming={false}
          keepBuffer={2}
        />

        {/* Uncertainty circle: only where the point is approximated */}
        {!exactLocation && (
          <Circle
            center={position}
            radius={200}
            pathOptions={{
              color: "#FF2D55",
              fillColor: "#FF2D55",
              fillOpacity: 0.08,
              weight: 1,
              opacity: 0.3,
            }}
          />
        )}

        {/* Custom Marker with Popup */}
        <Marker icon={customMarker} position={position} title={oneProduct.post_name || t("address")}>
          <Popup className="product-card-popup">
            <div className="product-popup-card">
              <p className="product-popup-title">{oneProduct.post_name}</p>
              <span className="product-popup-badge">{oneProduct.post_type}</span>
              {popupAddress && <p className="product-popup-address">📍 {popupAddress}</p>}
              {oneProduct.post_description && (
                <p className="product-popup-description">{oneProduct.post_description}</p>
              )}
            </div>
          </Popup>
        </Marker>
      </MapContainer>

      {/* Frosted precision badge at top-end of the standalone detail map (opposite zoom controls, clear of footer attribution) */}
      <div className="pointer-events-none absolute top-3 end-3 z-[400] select-none">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm ring-1 ring-border/70 backdrop-blur-md">
          {exactLocation ? (
            <ShieldCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ) : (
            <MapPin className="size-3.5 text-primary" aria-hidden="true" />
          )}
          <span>{exactLocation ? DETAIL_LABELS.exactMapOverlayPill : DETAIL_LABELS.approxMapOverlayPill}</span>
        </span>
      </div>
    </div>
  );
};

export default Leaflet;
