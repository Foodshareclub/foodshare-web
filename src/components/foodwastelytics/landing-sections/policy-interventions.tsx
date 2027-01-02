"use client";

import { FOODWASTELYTICS_UI as UI, POLICY_INTERVENTIONS } from "@/lib/foodwastelytics/data";
import { ShieldCheck, CheckCircle2 } from "lucide-react";
import type { LandingSectionsProps } from "./types";

export function PolicyInterventionsSection() {
  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b border-border/40 pb-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-foreground flex items-center gap-2.5">
            <ShieldCheck className="size-6 text-emerald-500" aria-hidden="true" />
            <span>{UI.interventionsTitle}</span>
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">{UI.interventionsSubtitle}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {POLICY_INTERVENTIONS.map((item) => (
          <div
            key={item.id}
            className="p-6 rounded-3xl bg-card/80 border border-border/50 backdrop-blur-xl shadow-md flex flex-col justify-between space-y-5 hover:border-emerald-500/40 hover:-translate-y-1 transition-all duration-300"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  {item.category}
                </span>
                <span className="text-xs font-mono font-bold px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                  {`${UI.roiPrefix}${item.roiRatio}`}
                </span>
              </div>
              <h3 className="text-base font-bold text-foreground">{item.title}</h3>
              <p className="text-xs text-muted-foreground leading-relaxed">{item.description}</p>
            </div>

            <div className="space-y-2 border-t border-border/40 pt-3">
              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                {UI.leversHeading}
              </span>
              <ul className="space-y-1.5">
                {item.bullets.map((b) => (
                  <li key={b} className="text-xs text-muted-foreground flex items-start gap-2 leading-relaxed">
                    <CheckCircle2 className="size-3.5 text-emerald-500 mt-0.5 shrink-0" aria-hidden="true" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2 border-t border-border/40 pt-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{UI.lossPotentialLabel}</span>
                <span className="font-mono font-bold text-foreground">
                  {`${UI.upToPrefix}${item.potentialLossReductionPct}%`}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{UI.globalValueLabel}</span>
                <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  {`${item.globalSavingsUsd}${UI.perYearSuffix}`}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
