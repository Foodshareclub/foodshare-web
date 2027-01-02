"use client";

import { GlassPanel } from "@/components/ui/glass";
import { m } from "framer-motion";
import { Heart, Leaf, Package, Utensils } from "lucide-react";

export function ImpactBanner({
  foodSavedKg,
  co2Prevented,
  mealsShared,
  successfulShares,
}: {
  foodSavedKg: number;
  co2Prevented: number;
  mealsShared: number;
  successfulShares: number;
}) {
  return (
    <m.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
      <GlassPanel className="bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-cyan-500/10 border-emerald-500/20">
        <div className="flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-full bg-emerald-500/20">
              <Leaf className="w-6 h-6 text-emerald-500" />
            </div>
            <div>
              <h3 className="font-semibold text-lg">Community Impact</h3>
              <p className="text-sm text-muted-foreground">Making a difference together</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-6 md:gap-8">
            <ImpactStat icon={Package} value={`${foodSavedKg.toLocaleString()}kg`} label="Food Saved" />
            <ImpactStat icon={Leaf} value={`${co2Prevented.toLocaleString()}kg`} label="CO₂ Prevented" />
            <ImpactStat icon={Utensils} value={mealsShared.toLocaleString()} label="Meals Shared" />
            <ImpactStat icon={Heart} value={successfulShares.toLocaleString()} label="Successful Shares" />
          </div>
        </div>
      </GlassPanel>
    </m.div>
  );
}

function ImpactStat({ icon: Icon, value, label }: { icon: typeof Package; value: string; label: string }) {
  return (
    <div className="text-center">
      <div className="flex items-center justify-center gap-1.5 mb-1">
        <Icon className="w-4 h-4 text-emerald-500" />
        <span className="text-xl font-bold">{value}</span>
      </div>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
