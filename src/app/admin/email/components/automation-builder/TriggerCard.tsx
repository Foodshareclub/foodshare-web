"use client";

import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Zap } from "lucide-react";
import type React from "react";

import { TRIGGER_TYPES } from "@/types/automations.types";
import { TRIGGER_ICONS } from "./constants";

interface TriggerCardProps {
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  onConfigChange: (config: Record<string, unknown>) => void;
}

export function TriggerCard({ triggerType, triggerConfig, onConfigChange }: TriggerCardProps): React.ReactElement {
  const trigger = TRIGGER_TYPES[triggerType as keyof typeof TRIGGER_TYPES];

  return (
    <Card className="bg-gradient-to-r from-primary/5 to-violet-500/5 border-primary/20">
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-primary/10 text-primary">
            {TRIGGER_ICONS[triggerType] || <Zap className="h-4 w-4" />}
          </div>
          <div className="flex-1">
            <p className="font-medium text-sm">{trigger?.label || "Unknown Trigger"}</p>
            <p className="text-xs text-muted-foreground">{trigger?.description}</p>

            {/* Trigger-specific config */}
            {triggerType === "inactivity" && (
              <div className="mt-3 flex items-center gap-2">
                <Label className="text-xs">Days inactive:</Label>
                <Input
                  type="number"
                  value={(triggerConfig.days_inactive as number) || 30}
                  onChange={(e) =>
                    onConfigChange({
                      ...triggerConfig,
                      days_inactive: Number.parseInt(e.target.value),
                    })
                  }
                  className="w-20 h-8 text-sm"
                  min={1}
                />
              </div>
            )}
            {triggerType === "food_listed_nearby" && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="flex items-center gap-2">
                  <Label className="text-xs">Radius (km):</Label>
                  <Input
                    type="number"
                    value={(triggerConfig.radius_km as number) || 5}
                    onChange={(e) =>
                      onConfigChange({
                        ...triggerConfig,
                        radius_km: Number.parseInt(e.target.value),
                      })
                    }
                    className="w-16 h-8 text-sm"
                    min={1}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Label className="text-xs">Max/day:</Label>
                  <Input
                    type="number"
                    value={(triggerConfig.max_per_day as number) || 3}
                    onChange={(e) =>
                      onConfigChange({
                        ...triggerConfig,
                        max_per_day: Number.parseInt(e.target.value),
                      })
                    }
                    className="w-16 h-8 text-sm"
                    min={1}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
