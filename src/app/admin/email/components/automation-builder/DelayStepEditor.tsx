"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Clock } from "lucide-react";
import type React from "react";

import type { AutomationStep } from "@/types/automations.types";
import { DELAY_PRESETS } from "./constants";
import { formatDelay } from "./utils";

interface DelayStepEditorProps {
  step: AutomationStep;
  onUpdate: (updates: Partial<AutomationStep>) => void;
}

export function DelayStepEditor({ step, onUpdate }: DelayStepEditorProps): React.ReactElement {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label className="text-xs">Wait Duration</Label>
        <Select
          value={String(step.delay_minutes || 1440)}
          onValueChange={(value) => onUpdate({ delay_minutes: Number.parseInt(value) })}
        >
          <SelectTrigger className="bg-background/50 h-9 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DELAY_PRESETS.map((preset) => (
              <SelectItem key={preset.minutes} value={String(preset.minutes)}>
                {preset.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-xs">Or custom (minutes)</Label>
        <Input
          type="number"
          value={step.delay_minutes || 1440}
          onChange={(e) => onUpdate({ delay_minutes: Number.parseInt(e.target.value) })}
          className="bg-background/50 h-9 text-sm"
          min={1}
        />
      </div>

      <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
        <p className="text-xs text-amber-700 dark:text-amber-400">
          <Clock className="h-3 w-3 inline me-1" />
          User will wait {formatDelay(step.delay_minutes || 0)} before the next step
        </p>
      </div>
    </div>
  );
}
