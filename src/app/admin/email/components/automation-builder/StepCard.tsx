"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { m } from "framer-motion";
import { ArrowDown, ChevronRight, Trash2 } from "lucide-react";
import type React from "react";

import type { AutomationStep } from "@/types/automations.types";
import { STEP_CONFIGS } from "./constants";
import { formatDelay } from "./utils";

interface StepCardProps {
  step: AutomationStep;
  index: number;
  isSelected: boolean;
  onSelect: () => void;
  onRemove: () => void;
}

export function StepCard({ step, index, isSelected, onSelect, onRemove }: StepCardProps): React.ReactElement {
  const config = STEP_CONFIGS[step.type];

  const getStepSummary = (): string => {
    switch (step.type) {
      case "email":
        return step.subject || step.template_slug || "No subject set";
      case "delay":
        return formatDelay(step.delay_minutes || 0);
      case "condition":
        return step.condition
          ? `${step.condition.field} ${step.condition.operator} ${step.condition.value}`
          : "No condition set";
      default:
        return "";
    }
  };

  return (
    <div className="relative">
      {/* Connector line */}
      {index > 0 && <div className="absolute start-6 -top-2 w-0.5 h-2 bg-border" />}

      <m.button
        layout
        onClick={onSelect}
        className={cn(
          "w-full flex items-center gap-3 p-3 rounded-xl border transition-all text-start group",
          isSelected
            ? "border-primary bg-primary/5 shadow-sm"
            : "border-border/50 bg-background/50 hover:border-primary/30 hover:bg-muted/30",
        )}
      >
        {/* Step number & icon */}
        <div className={cn("p-2 rounded-lg", config.bgColor, config.color)}>{config.icon}</div>

        {/* Step info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
              Step {index + 1}
            </Badge>
            <span className="text-sm font-medium">{config.label}</span>
          </div>
          <p className="text-xs text-muted-foreground truncate mt-0.5">{getStepSummary()}</p>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-rose-500 hover:text-rose-600 hover:bg-rose-500/10"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove();
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Remove step</TooltipContent>
          </Tooltip>
        </div>

        {/* Selection indicator */}
        {isSelected && <ChevronRight className="h-4 w-4 text-primary flex-shrink-0" />}
      </m.button>

      {/* Arrow to next step */}
      <div className="flex justify-center py-1">
        <ArrowDown className="h-4 w-4 text-muted-foreground/50" />
      </div>
    </div>
  );
}
