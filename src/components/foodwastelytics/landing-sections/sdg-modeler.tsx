"use client";

import { FOODWASTELYTICS_UI as UI } from "@/lib/foodwastelytics/data";
import { Target } from "lucide-react";
import type { SdgSimulationMetrics } from "@/lib/foodwastelytics/types";
import type { LandingSectionsProps } from "./types";

type SdgModelerSectionProps = Pick<
  LandingSectionsProps,
  "targetReductionPct" | "onChangeTargetReductionPct" | "simulatedReductionMetrics"
>;

export function SdgModelerSection({
  targetReductionPct,
  onChangeTargetReductionPct,
  simulatedReductionMetrics,
}: SdgModelerSectionProps) {
  return (
    <section className="rounded-3xl p-6 sm:p-10 bg-gradient-to-br from-emerald-500/10 via-card/85 to-card/50 border border-emerald-500/25 shadow-xl space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest flex items-center gap-2">
            <Target className="size-4" aria-hidden="true" />
            <span>{UI.scenarioSimulationTitle}</span>
          </span>
          <h3 className="text-xl sm:text-2xl font-black text-foreground">{UI.scenarioMilestonePrompt}</h3>
          <p className="text-xs sm:text-sm text-muted-foreground max-w-2xl">{UI.scenarioDescription}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 p-1.5 bg-muted/60 border border-border/50 rounded-xl text-xs font-bold">
          {[10, 25, 50, 60].map((pct) => (
            <button
              key={pct}
              type="button"
              onClick={() => onChangeTargetReductionPct(pct)}
              className={`px-3.5 py-2 rounded-lg transition-all cursor-pointer ${
                targetReductionPct === pct
                  ? "bg-emerald-600 text-white shadow-md font-bold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {`${pct}% ${pct === 50 ? UI.unSdgGoalTag : ""}`.trim()}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="p-4 rounded-2xl bg-card/80 border border-border/40 shadow-xs space-y-1">
          <span className="text-xs font-semibold text-muted-foreground block">{UI.statFoodRescued}</span>
          <span className="text-2xl sm:text-3xl font-black text-foreground font-mono block">
            {`${simulatedReductionMetrics.divertedTonnesMillions}${UI.statFoodRescuedUnit}`}
          </span>
          <span className="text-[11px] text-muted-foreground block">{UI.statFoodRescuedSub}</span>
        </div>

        <div className="p-4 rounded-2xl bg-card/80 border border-border/40 shadow-xs space-y-1">
          <span className="text-xs font-semibold text-muted-foreground block">{UI.statCapitalRetained}</span>
          <span className="text-2xl sm:text-3xl font-black text-emerald-600 dark:text-emerald-400 font-mono block">
            {`+$${simulatedReductionMetrics.capitalSavedBillions}B`}
          </span>
          <span className="text-[11px] text-muted-foreground block">{UI.statCapitalRetainedSub}</span>
        </div>

        <div className="p-4 rounded-2xl bg-card/80 border border-border/40 shadow-xs space-y-1">
          <span className="text-xs font-semibold text-muted-foreground block">{UI.statEmissionsAvoided}</span>
          <span className="text-2xl sm:text-3xl font-black text-foreground font-mono block">
            {`${simulatedReductionMetrics.co2AvoidedGigatonnes} ${UI.statEmissionsAvoidedUnit}`}
          </span>
          <span className="text-[11px] text-muted-foreground block">{UI.statEmissionsAvoidedSub}</span>
        </div>

        <div className="p-4 rounded-2xl bg-card/80 border border-border/40 shadow-xs space-y-1">
          <span className="text-xs font-semibold text-muted-foreground block">{UI.statWaterSaved}</span>
          <span className="text-2xl sm:text-3xl font-black text-sky-600 dark:text-sky-400 font-mono block">
            {`${simulatedReductionMetrics.waterSavedKm3} ${UI.statWaterSavedUnit}`}
          </span>
          <span className="text-[11px] text-muted-foreground block">{UI.statWaterSavedSub}</span>
        </div>

        <div className="p-4 rounded-2xl bg-card/80 border border-border/40 shadow-xs space-y-1 col-span-2 sm:col-span-1">
          <span className="text-xs font-semibold text-muted-foreground block">{UI.statPeopleNourished}</span>
          <span className="text-2xl sm:text-3xl font-black text-emerald-600 dark:text-emerald-400 font-mono block">
            {`${simulatedReductionMetrics.peopleFedMillions}M`}
          </span>
          <span className="text-[11px] text-muted-foreground block">{UI.statPeopleNourishedSub}</span>
        </div>
      </div>

      <div className="space-y-4 pt-4 border-t border-border/40">
        <h4 className="text-sm font-bold text-foreground">{UI.milestonesTitle}</h4>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <div className="p-4 rounded-2xl bg-card/60 border border-border/40 space-y-1.5">
            <span className="text-xs font-mono font-bold text-muted-foreground">{UI.m1Tag}</span>
            <h5 className="font-bold text-foreground text-xs">{UI.m1Title}</h5>
            <p className="text-[11px] text-muted-foreground leading-relaxed">{UI.m1Desc}</p>
          </div>

          <div className="p-4 rounded-2xl bg-card/60 border border-border/40 space-y-1.5">
            <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400">{UI.m2Tag}</span>
            <h5 className="font-bold text-foreground text-xs">{UI.m2Title}</h5>
            <p className="text-[11px] text-muted-foreground leading-relaxed">{UI.m2Desc}</p>
          </div>

          <div className="p-4 rounded-2xl bg-card/60 border border-border/40 space-y-1.5">
            <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400">{UI.m3Tag}</span>
            <h5 className="font-bold text-foreground text-xs">{UI.m3Title}</h5>
            <p className="text-[11px] text-muted-foreground leading-relaxed">{UI.m3Desc}</p>
          </div>

          <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 space-y-1.5">
            <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400">{UI.m4Tag}</span>
            <h5 className="font-bold text-foreground text-xs">{UI.m4Title}</h5>
            <p className="text-[11px] text-muted-foreground leading-relaxed">{UI.m4Desc}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
