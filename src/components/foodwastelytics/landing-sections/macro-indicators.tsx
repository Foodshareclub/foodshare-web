"use client";

import { FOODWASTELYTICS_UI as UI, GLOBAL_MACRO_INDICATORS } from "@/lib/foodwastelytics/data";
import { Globe } from "lucide-react";
import type { LandingSectionsProps } from "./types";

export function MacroIndicatorsSection() {
  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b border-border/40 pb-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-foreground flex items-center gap-2.5">
            <Globe className="size-6 text-emerald-500" aria-hidden="true" />
            <span>{UI.macroSectionTitle}</span>
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">{UI.macroSectionSubtitle}</p>
        </div>
        <span className="text-xs font-semibold px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400">
          {UI.championsBadge}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {GLOBAL_MACRO_INDICATORS.map((metric) => {
          const IconComponent = metric.icon;
          return (
            <div
              key={metric.id}
              className="rounded-3xl p-6 sm:p-8 bg-card/80 border border-border/50 backdrop-blur-xl shadow-lg hover:border-emerald-500/40 hover:shadow-emerald-500/5 transition-all duration-300 flex flex-col justify-between space-y-6 relative overflow-hidden"
            >
              <div
                className={`absolute -end-16 -bottom-16 w-52 h-52 bg-gradient-to-br ${metric.gradient} rounded-full blur-3xl pointer-events-none`}
              />
              <div>
                <div className="flex items-center justify-between gap-2 mb-4">
                  <span className="text-xs font-extrabold uppercase tracking-widest text-muted-foreground">
                    {metric.label}
                  </span>
                  <div className="size-10 rounded-xl bg-muted/60 text-emerald-600 dark:text-emerald-400 border border-border/40 flex items-center justify-center shrink-0">
                    <IconComponent className="size-5" aria-hidden="true" />
                  </div>
                </div>

                <div className="flex items-baseline gap-3 my-2">
                  <span className="text-4xl sm:text-5xl font-black tracking-tight text-foreground font-mono">
                    {metric.value}
                  </span>
                  <span className="text-sm sm:text-base font-bold text-muted-foreground uppercase tracking-wider">
                    {metric.unit}
                  </span>
                </div>
              </div>

              <div className="space-y-2.5 pt-4 border-t border-border/40">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 px-2 py-0.5 rounded-md bg-emerald-500/10 self-start inline-block">
                  {metric.badge}
                </span>
                <ul className="space-y-2 mt-2">
                  {metric.bullets.map((bullet) => (
                    <li key={bullet} className="text-xs text-muted-foreground flex items-start gap-2.5 leading-relaxed">
                      <span className="size-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                      <span>{bullet}</span>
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
