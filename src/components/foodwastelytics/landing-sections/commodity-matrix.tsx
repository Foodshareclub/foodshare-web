"use client";

import { COMMODITY_MATRIX, FOODWASTELYTICS_UI as UI } from "@/lib/foodwastelytics/data";
import { Package, Flame } from "lucide-react";
import type { LandingSectionsProps } from "./types";

export function CommodityMatrixSection() {
  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b border-border/40 pb-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-foreground flex items-center gap-2.5">
            <Package className="size-6 text-emerald-500" aria-hidden="true" />
            <span>{UI.commoditiesTitle}</span>
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">{UI.commoditiesSubtitle}</p>
        </div>
      </div>

      <div className="p-6 rounded-3xl bg-gradient-to-br from-card/90 via-card/60 to-card/40 border border-border/50 backdrop-blur-xl shadow-md space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest flex items-center gap-2">
            <Flame className="size-4" aria-hidden="true" />
            <span>{UI.paradoxTitle}</span>
          </span>
          <span className="px-3.5 py-1 rounded-full bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-bold self-start sm:self-auto">
            {UI.beefStatBadge}
          </span>
        </div>
        <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed max-w-4xl">{UI.paradoxBody}</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {COMMODITY_MATRIX.map((c) => {
          const IconComp = c.icon;
          return (
            <div
              key={c.id}
              className="rounded-3xl p-6 bg-card/80 border border-border/50 backdrop-blur-xl shadow-md flex flex-col justify-between hover:border-emerald-500/40 hover:-translate-y-1 transition-all duration-300 space-y-5"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <div className="size-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                      <IconComp className="size-5" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="font-extrabold text-foreground text-sm sm:text-base">{c.name}</h3>
                      <span className="text-xs text-muted-foreground">{c.category}</span>
                    </div>
                  </div>
                  <span className="text-xs font-mono font-bold px-2.5 py-1 rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400">
                    {`${c.lossRatePct}${UI.wastedSuffix}`}
                  </span>
                </div>

                <div className="space-y-1.5 border-t border-border/40 pt-3 mt-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{UI.volumeLostLabel}</span>
                    <span className="font-mono font-bold text-foreground">
                      {`${c.annualLossMt} ${UI.millionTonnesUnit}`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{UI.carbonPenaltyLabel}</span>
                    <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      {`${c.carbonIntensity} ${UI.co2PerKgUnit}`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{UI.waterFootprintLabel}</span>
                    <span className="font-mono font-bold text-sky-600 dark:text-sky-400">
                      {`${c.waterFootprintLiters.toLocaleString()} ${UI.litersPerKgUnit}`}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-2 border-t border-border/40 pt-3">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                  {UI.lossDriversHeading}
                </span>
                <ul className="space-y-1.5">
                  {c.bullets.map((b) => (
                    <li key={b} className="text-[11px] text-muted-foreground flex items-start gap-2 leading-relaxed">
                      <span className="size-1 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
