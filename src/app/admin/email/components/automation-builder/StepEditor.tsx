"use client";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { X } from "lucide-react";
import type React from "react";

import type { AutomationStep, EmailTemplate } from "@/types/automations.types";
import { ConditionStepEditor } from "./ConditionStepEditor";
import { DelayStepEditor } from "./DelayStepEditor";
import { EmailStepEditor } from "./EmailStepEditor";
import { STEP_CONFIGS } from "./constants";

interface StepEditorProps {
  step: AutomationStep;
  index: number;
  templates: EmailTemplate[];
  onUpdate: (updates: Partial<AutomationStep>) => void;
  onClose: () => void;
}

export function StepEditor({ step, index, templates, onUpdate, onClose }: StepEditorProps): React.ReactElement {
  const config = STEP_CONFIGS[step.type];

  return (
    <div className="p-4 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className={cn("p-1.5 rounded-lg", config.bgColor, config.color)}>{config.icon}</div>
          <div>
            <p className="font-medium text-sm">{config.label}</p>
            <p className="text-xs text-muted-foreground">Step {index + 1}</p>
          </div>
        </div>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <Separator />

      {/* Email Step Editor */}
      {step.type === "email" && <EmailStepEditor step={step} templates={templates} onUpdate={onUpdate} />}

      {/* Delay Step Editor */}
      {step.type === "delay" && <DelayStepEditor step={step} onUpdate={onUpdate} />}

      {/* Condition Step Editor */}
      {step.type === "condition" && <ConditionStepEditor step={step} onUpdate={onUpdate} />}
    </div>
  );
}
