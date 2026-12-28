"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type React from "react";

import type { AutomationStep } from "@/types/automations.types";

interface ConditionStepEditorProps {
  step: AutomationStep;
  onUpdate: (updates: Partial<AutomationStep>) => void;
}

export function ConditionStepEditor({ step, onUpdate }: ConditionStepEditorProps): React.ReactElement {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label className="text-xs">Field</Label>
        <Select
          value={step.condition?.field || ""}
          onValueChange={(value) =>
            onUpdate({
              condition: {
                ...step.condition,
                field: value,
                operator: step.condition?.operator || "equals",
                value: step.condition?.value || "",
              },
            })
          }
        >
          <SelectTrigger className="bg-background/50 h-9 text-sm">
            <SelectValue placeholder="Select field..." />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="last_seen_at">Last seen</SelectItem>
            <SelectItem value="email_opened">Email opened</SelectItem>
            <SelectItem value="profile_complete">Profile complete</SelectItem>
            <SelectItem value="has_listings">Has listings</SelectItem>
            <SelectItem value="total_shares">Total shares</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-xs">Operator</Label>
        <Select
          value={step.condition?.operator || "equals"}
          onValueChange={(value) =>
            onUpdate({
              condition: {
                ...step.condition,
                field: step.condition?.field || "",
                operator: value,
                value: step.condition?.value || "",
              },
            })
          }
        >
          <SelectTrigger className="bg-background/50 h-9 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="equals">Equals</SelectItem>
            <SelectItem value="not_equals">Not equals</SelectItem>
            <SelectItem value="greater_than">Greater than</SelectItem>
            <SelectItem value="less_than">Less than</SelectItem>
            <SelectItem value="older_than">Older than</SelectItem>
            <SelectItem value="newer_than">Newer than</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-xs">Value</Label>
        <Input
          value={String(step.condition?.value || "")}
          onChange={(e) =>
            onUpdate({
              condition: {
                ...step.condition,
                field: step.condition?.field || "",
                operator: step.condition?.operator || "equals",
                value: e.target.value,
              },
            })
          }
          placeholder="Value..."
          className="bg-background/50 h-9 text-sm"
        />
      </div>
    </div>
  );
}
