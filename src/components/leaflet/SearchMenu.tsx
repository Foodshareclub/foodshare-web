"use client";

// @ts-expect-error leaflet-geosearch types mismatch in tsrs
import { GeoSearchControl, OpenStreetMapProvider, type SearchControlOptions } from "leaflet-geosearch";
import { useEffect, useRef } from "react";
import { useMap } from "react-leaflet";
import "leaflet-geosearch/dist/geosearch.css";
import { MAP_CONFIG } from "@/lib/config";
import icon from "@/assets/location-red.svg";
import { type Control, Icon } from "leaflet";

// leaflet-geosearch@5 exposes SearchControlOptions cleanly, while tsrs still
// requires an explicit construct signature cast on the factory return type.
const GeoSearchControlCtor = GeoSearchControl as unknown as new (options: SearchControlOptions) => Control;

export const SearchMenu = () => {
  const map = useMap();
  const controlRef = useRef<Control | null>(null);

  useEffect(() => {
    // Only add the control once
    if (controlRef.current) return;

    // Verify map instance and its control corners exist and are attached
    const mapWithCorners = map as unknown as {
      _controlCorners?: Record<string, HTMLElement>;
      _container?: HTMLElement;
    };
    if (!mapWithCorners?._controlCorners || !mapWithCorners._controlCorners.topleft) {
      return;
    }

    try {
      const provider = new OpenStreetMapProvider({
        params: {
          "accept-language": "en",
          email: MAP_CONFIG.geocodingContactEmail,
        },
      });

      const searchMarkerIcon = new Icon({
        iconUrl: icon.src,
        iconSize: [25, 25],
      });

      const searchControl = new GeoSearchControlCtor({
        style: "button",
        notFoundMessage: "Sorry, that address could not be found.",
        provider: provider,
        showMarker: true,
        retainZoomLevel: true,
        autoClose: true,
        autoComplete: false,
        marker: {
          icon: searchMarkerIcon,
          draggable: false,
        },
      });

      controlRef.current = searchControl;
      map.addControl(searchControl);
    } catch (err) {
      console.warn("[SearchMenu] Could not add search control:", err);
      controlRef.current = null;
    }

    // Cleanup on unmount
    return () => {
      if (controlRef.current) {
        try {
          const mapInstance = map as unknown as {
            _controlCorners?: Record<string, unknown>;
          };
          if (mapInstance?._controlCorners?.topleft) {
            map.removeControl(controlRef.current);
          }
        } catch {
          // Map was already torn down by Leaflet
        } finally {
          controlRef.current = null;
        }
      }
    };
  }, [map]);

  return null;
};
