"use client";

import { FOODWASTELYTICS_UI as UI } from "@/lib/foodwastelytics/data";
import { BarChart3 } from "lucide-react";
import type { RegionalMetric } from "@/lib/foodwastelytics/types";
import type { LandingSectionsProps } from "./types";

type RegionalBenchmarksSectionProps = Pick<
  LandingSectionsProps,
  "regionalViewMode" | "onChangeRegionalViewMode" | "filteredRegions"
>;

export function RegionalBenchmarksSection({
  regionalViewMode,
  onChangeRegionalViewMode,
  filteredRegions,
}: RegionalBenchmarksSectionProps) {
  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-3 border-b border-border/40 pb-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-foreground flex items-center gap-2.5">
            <BarChart3 className="size-6 text-emerald-500" aria-hidden="true" />
            <span>{UI.regionalTitle}</span>
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">{UI.regionalSubtitle}</p>
        </div>

        <div className="flex items-center gap-1.5 p-1 bg-muted/60 border border-border/50 rounded-xl text-xs font-semibold self-start sm:self-auto">
          <button
            type="button"
            onClick={() => onChangeRegionalViewMode("perCapita")}
            className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
              regionalViewMode === "perCapita"
                ? "bg-card text-foreground font-bold shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {UI.perCapitaToggle}
          </button>
          <button
            type="button"
            onClick={() => onChangeRegionalViewMode("totalMass")}
            className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
              regionalViewMode === "totalMass"
                ? "bg-card text-foreground font-bold shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {UI.totalMassToggle}
          </button>
        </div>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="regional-table-caption"
        className="table-wrapper rounded-3xl border border-border/50 bg-card/80 backdrop-blur-xl overflow-x-auto focus:outline-none focus:ring-2 focus:ring-emerald-500/40 shadow-lg"
      >
        <table className="w-full text-start text-xs border-collapse">
          <caption id="regional-table-caption" className="sr-only">
            {UI.tableCaption}
          </caption>
          <thead className="sticky top-0 bg-muted/80 backdrop-blur-md border-b border-border/50 z-10 text-muted-foreground font-semibold">
            <tr>
              <th scope="col" className="py-3.5 px-5 text-start font-bold">
                {UI.colRegion}
              </th>
              <th scope="col" className="py-3.5 px-5 text-start font-bold">
                {UI.colEconomicTier}
              </th>
              <th scope="col" className="py-3.5 px-5 text-end font-bold">
                {UI.colPerCapita}
              </th>
              <th scope="col" className="py-3.5 px-5 text-end font-bold">
                {UI.colTotalLoss}
              </th>
              <th scope="col" className="py-3.5 px-5 text-start font-bold">
                {UI.colPrimaryVulnerability}
              </th>
              <th scope="col" className="py-3.5 px-5 text-end font-bold">
                {UI.colHouseholdShare}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40">
            {filteredRegions.map((region) => (
              <tr key={region.id} className="hover:bg-muted/40 transition-colors">
                <th scope="row" className="py-3.5 px-5 text-start font-bold text-foreground">
                  {region.region}
                </th>
                <td className="py-3.5 px-5 text-start text-muted-foreground">
                  <span className="px-2.5 py-0.5 rounded-md bg-muted text-[11px] font-medium">
                    {region.economicTier}
                  </span>
                </td>
                <td className="py-3.5 px-5 text-end font-mono font-bold text-foreground">
                  {`${region.perCapitaKg} ${UI.kgUnit}`}
                </td>
                <td className="py-3.5 px-5 text-end font-mono font-bold text-foreground">
                  {`${region.totalLossMt} ${UI.mtUnit}`}
                </td>
                <td className="py-3.5 px-5 text-start text-muted-foreground font-medium">{region.primaryStage}</td>
                <td className="py-3.5 px-5 text-end">
                  <div className="inline-flex items-center gap-2">
                    <div className="w-16 h-1.5 bg-muted rounded-full overflow-hidden">
                      <div
                        style={{ width: `${region.householdSharePct}%` }}
                        className="h-full bg-emerald-500 rounded-full"
                      />
                    </div>
                    <span className="font-mono text-muted-foreground">{`${region.householdSharePct}%`}</span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
