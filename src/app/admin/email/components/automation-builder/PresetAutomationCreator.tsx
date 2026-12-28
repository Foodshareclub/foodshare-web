"use client";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { Clock, Heart, UserPlus, Zap } from "lucide-react";
import type React from "react";
import { useState, useTransition } from "react";

import { createPresetAutomation } from "@/app/actions/automations";

interface PresetAutomationCreatorProps {
  onCreated: () => void;
}

export function PresetAutomationCreator({ onCreated }: PresetAutomationCreatorProps): React.ReactElement {
  const [isPending, startTransition] = useTransition();
  const [creatingPreset, setCreatingPreset] = useState<string | null>(null);

  const handleCreatePreset = (preset: "welcome" | "reengagement" | "food_alert"): void => {
    setCreatingPreset(preset);
    startTransition(async () => {
      const result = await createPresetAutomation(preset);
      if (result.success) {
        onCreated();
      }
      setCreatingPreset(null);
    });
  };

  const presets = [
    {
      id: "welcome" as const,
      name: "Welcome Series",
      description: "Onboard new subscribers with a 3-email sequence",
      trigger: "On signup",
      icon: <UserPlus className="h-5 w-5" />,
      color: "emerald",
    },
    {
      id: "reengagement" as const,
      name: "Re-engagement",
      description: "Win back inactive users after 30 days",
      trigger: "Inactivity",
      icon: <Clock className="h-5 w-5" />,
      color: "amber",
    },
    {
      id: "food_alert" as const,
      name: "Food Alert",
      description: "Notify users when food is available nearby",
      trigger: "New listing",
      icon: <Heart className="h-5 w-5" />,
      color: "rose",
    },
  ];

  const colorClasses = {
    emerald: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20",
    amber: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20 hover:bg-amber-500/20",
    rose: "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20 hover:bg-rose-500/20",
  };

  return (
    <div className="grid md:grid-cols-3 gap-4">
      {presets.map((preset) => (
        <button
          type="button"
          key={preset.id}
          onClick={() => handleCreatePreset(preset.id)}
          disabled={isPending}
          className={cn(
            "flex items-start gap-3 p-4 rounded-xl border transition-all text-start group disabled:opacity-50",
            colorClasses[preset.color as keyof typeof colorClasses],
          )}
        >
          <div className="p-2 rounded-lg bg-current/10">
            {creatingPreset === preset.id ? (
              <div className="h-5 w-5 border-2 border-current border-t-transparent rounded-full animate-spin" />
            ) : (
              preset.icon
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-medium text-sm">{preset.name}</p>
            <p className="text-xs opacity-80 line-clamp-2 mt-0.5">{preset.description}</p>
            <Badge variant="secondary" className="mt-2 text-[10px]">
              <Zap className="h-3 w-3 me-1" />
              {preset.trigger}
            </Badge>
          </div>
        </button>
      ))}
    </div>
  );
}
