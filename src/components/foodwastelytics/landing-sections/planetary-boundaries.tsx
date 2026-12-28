"use client";

import { FOODWASTELYTICS_UI as UI } from "@/lib/foodwastelytics/data";
import { Compass } from "lucide-react";
import type { LandingSectionsProps } from "./types";

export function PlanetaryBoundariesSection() {
  return (
    <section className="rounded-3xl p-6 sm:p-10 bg-gradient-to-br from-card/90 via-card/60 to-card/40 border border-border/50 backdrop-blur-xl shadow-md space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border/40 pb-4">
        <div>
          <h3 className="text-lg sm:text-xl font-bold text-foreground flex items-center gap-2">
            <Compass className="size-5 text-emerald-500" aria-hidden="true" />
            <span>{UI.boundariesTitle}</span>
          </h3>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">{UI.boundariesSubtitle}</p>
        </div>
        <span className="text-xs font-semibold px-3 py-1 rounded-full bg-muted text-foreground border border-border/40">
          {UI.championsLabel}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="p-5 rounded-2xl bg-card/60 border border-border/40 space-y-2">
          <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider block">
            {UI.arableLandTitle}
          </span>
          <span className="text-2xl sm:text-3xl font-black text-foreground font-mono block">{UI.arableLandValue}</span>
          <p className="text-xs text-muted-foreground leading-relaxed">{UI.arableLandDesc}</p>
        </div>

        <div className="p-5 rounded-2xl bg-card/60 border border-emerald-500/30 space-y-2">
          <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider block">
            {UI.hungerCapacityTitle}
          </span>
          <span className="text-2xl sm:text-3xl font-black text-emerald-600 dark:text-emerald-400 font-mono block">
            {UI.hungerCapacityValue}
          </span>
          <p className="text-xs text-muted-foreground leading-relaxed">{UI.hungerCapacityDesc}</p>
        </div>

        <div className="p-5 rounded-2xl bg-card/60 border border-border/40 space-y-2">
          <span className="text-xs font-bold text-amber-500 uppercase tracking-wider block">{UI.methaneTitle}</span>
          <span className="text-2xl sm:text-3xl font-black text-amber-500 font-mono block">{UI.methaneValue}</span>
          <p className="text-xs text-muted-foreground leading-relaxed">{UI.methaneDesc}</p>
        </div>

        <div className="p-5 rounded-2xl bg-card/60 border border-border/40 space-y-2">
          <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider block">
            {UI.fertilizerTitle}
          </span>
          <span className="text-2xl sm:text-3xl font-black text-foreground font-mono block">{UI.fertilizerValue}</span>
          <p className="text-xs text-muted-foreground leading-relaxed">{UI.fertilizerDesc}</p>
        </div>
      </div>
    </section>
  );
}
