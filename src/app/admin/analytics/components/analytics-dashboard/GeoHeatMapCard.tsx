"use client";

import { MapPin } from "lucide-react";
import dynamic from "next/dynamic";

import { ChartCard } from "../ChartCard";

// Dynamic import for Leaflet-based component (client-side only)
const GeoHeatMap = dynamic(() => import("../GeoHeatMap").then((mod) => mod.GeoHeatMap), {
  ssr: false,
  loading: () => (
    <div className="h-[400px] flex items-center justify-center bg-muted/20 rounded-lg">
      <div className="flex items-center gap-2 text-muted-foreground">
        <MapPin className="h-5 w-5 animate-pulse" />
        <span>Loading map...</span>
      </div>
    </div>
  ),
});

export function GeoHeatMapCard() {
  return (
    <ChartCard title="Geographic Activity" subtitle="Where food sharing is happening" delay={9} minHeight="450px">
      <GeoHeatMap />
    </ChartCard>
  );
}
