"use client";

import { FOODWASTELYTICS_UI as UI, SUPPLY_CHAIN_STAGES } from "@/lib/foodwastelytics/data";
import { Layers, AlertTriangle, Zap, CheckCircle2 } from "lucide-react";
import type { SupplyChainStage } from "@/lib/foodwastelytics/types";
import type { LandingSectionsProps } from "./types";

type SupplyChainFlowSectionProps = Pick<LandingSectionsProps, "selectedStageId" | "onSelectStageId" | "activeStage">;

export function SupplyChainFlowSection({ selectedStageId, onSelectStageId, activeStage }: SupplyChainFlowSectionProps) {
  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b border-border/40 pb-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-foreground flex items-center gap-2.5">
            <Layers className="size-6 text-emerald-500" aria-hidden="true" />
            <span>{UI.flowTitle}</span>
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">{UI.flowSubtitle}</p>
        </div>
        <span className="text-xs font-semibold px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400">
          {UI.mappedBadge}
        </span>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-muted-foreground font-semibold px-1">
          <span>{UI.streamOutput}</span>
          <span>{UI.streamDiverted}</span>
        </div>
        <div className="h-7 w-full rounded-2xl bg-muted/60 overflow-hidden flex p-1 gap-1 border border-border/50">
          {SUPPLY_CHAIN_STAGES.map((stg) => (
            <button
              type="button"
              key={stg.id}
              onClick={() => onSelectStageId(stg.id)}
              style={{ width: `${stg.percentageOfLoss}%` }}
              className={`h-full rounded-xl transition-all cursor-pointer relative group ${
                selectedStageId === stg.id
                  ? "bg-emerald-600 shadow-md ring-2 ring-emerald-500/40"
                  : "bg-emerald-500/25 hover:bg-emerald-500/40"
              }`}
              aria-label={`${stg.name}: ${stg.percentageOfLoss}%`}
            />
          ))}
        </div>
        <div className="flex items-center justify-between text-[11px] text-muted-foreground px-1">
          <span>{UI.ribbonField}</span>
          <span>{UI.ribbonColdChain}</span>
          <span>{UI.ribbonProcessing}</span>
          <span>{UI.ribbonRetail}</span>
          <span>{UI.ribbonConsumer}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {SUPPLY_CHAIN_STAGES.map((stage) => {
          const isSelected = selectedStageId === stage.id;
          return (
            <button
              type="button"
              key={stage.id}
              onClick={() => onSelectStageId(stage.id)}
              className={`p-4 rounded-2xl border text-start transition-all cursor-pointer flex flex-col justify-between ${
                isSelected
                  ? "bg-card border-emerald-500 ring-1 ring-emerald-500/40 shadow-md"
                  : "bg-card/60 hover:bg-card border-border/50"
              }`}
            >
              <div className="space-y-1 mb-2">
                <span className="text-xs font-bold text-foreground block">{stage.name}</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold inline-block">
                  {stage.percentageOfLoss}
                  {UI.lossSuffix}
                </span>
              </div>
              <div className="flex items-baseline justify-between mt-2 pt-2 border-t border-border/40 text-xs">
                <span className="text-muted-foreground">{UI.volumeLabel}</span>
                <span className="font-mono font-bold text-foreground">{`${stage.lossTonnes} ${UI.tonnesUnit}`}</span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="rounded-3xl p-6 sm:p-8 bg-card/85 border border-emerald-500/30 backdrop-blur-xl shadow-lg space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border/40 pb-4">
          <div>
            <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest">
              {UI.stageDeepDiveTelemetry}
            </span>
            <h3 className="text-xl font-extrabold text-foreground mt-0.5">{activeStage.name}</h3>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="px-3.5 py-1.5 rounded-xl bg-muted/60 border border-border/40 text-xs">
              <span className="text-muted-foreground">{UI.annualLossLabel}</span>
              <span className="font-bold font-mono text-foreground">{activeStage.economicLoss}</span>
            </div>
            <div className="px-3.5 py-1.5 rounded-xl bg-muted/60 border border-border/40 text-xs">
              <span className="text-muted-foreground">{UI.ghgShareLabel}</span>
              <span className="font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {activeStage.ghgSharePct}
                {UI.footprintSuffix}
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-2">
              <AlertTriangle className="size-4 text-amber-500" aria-hidden="true" />
              <span>{UI.systemicDriversTitle}</span>
            </h4>
            <ul className="space-y-2.5">
              {activeStage.primaryDrivers.map((driver) => (
                <li
                  key={driver}
                  className="text-xs text-muted-foreground flex items-start gap-2.5 bg-muted/30 p-3 rounded-xl border border-border/30 leading-relaxed"
                >
                  <span className="size-1.5 rounded-full bg-amber-500 mt-1.5 shrink-0" />
                  <span>{driver}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-2">
              <Zap className="size-4 text-emerald-500" aria-hidden="true" />
              <span>{UI.mitigationSolutionsTitle}</span>
            </h4>
            <ul className="space-y-2.5">
              {activeStage.mitigationTech.map((tech) => (
                <li
                  key={tech}
                  className="text-xs text-foreground flex items-start gap-2.5 bg-emerald-500/10 p-3 rounded-xl border border-emerald-500/20 leading-relaxed"
                >
                  <CheckCircle2 className="size-4 text-emerald-500 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{tech}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
