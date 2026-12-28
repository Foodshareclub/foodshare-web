"use client";

/**
 * AutomationBuilder - Visual email automation flow builder
 * Features:
 * - Visual step editor with drag-and-drop
 * - Step types: email, delay, condition
 * - Template selector
 * - Trigger configuration
 * - Preview mode
 *
 * Componentized (t_7bc6d3d7): flow state lives in useAutomationBuilder, the
 * trigger/step/editor regions in ./automation-builder/, and the preset grid in
 * PresetAutomationCreator (re-exported below). External API unchanged.
 */

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { m } from "framer-motion";
import { AlertCircle, CheckCircle, FileText, Plus, Save, Settings, Zap } from "lucide-react";
import type React from "react";

import type { AutomationFlow } from "@/types/automations.types";
import { TRIGGER_TYPES } from "@/types/automations.types";
import { STEP_CONFIGS, TRIGGER_ICONS } from "./automation-builder/constants";
import { StepCard } from "./automation-builder/StepCard";
import { StepEditor } from "./automation-builder/StepEditor";
import { TriggerCard } from "./automation-builder/TriggerCard";
import type { AutomationBuilderProps, StepType } from "./automation-builder/types";
import { useAutomationBuilder } from "./automation-builder/useAutomationBuilder";

export { PresetAutomationCreator } from "./automation-builder/PresetAutomationCreator";

export function AutomationBuilder({
  flow,
  templates = [],
  onClose,
  onSave,
}: AutomationBuilderProps): React.ReactElement {
  const {
    isPending,
    result,
    name,
    setName,
    description,
    setDescription,
    triggerType,
    setTriggerType,
    triggerConfig,
    setTriggerConfig,
    steps,
    selectedStepIndex,
    setSelectedStepIndex,
    isEditing,
    handleAddStep,
    handleRemoveStep,
    handleUpdateStep,
    handleSave,
  } = useAutomationBuilder({ flow, onClose, onSave });

  return (
    <div className="flex flex-col h-full max-h-[85vh]">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border/50">
        <div>
          <h2 className="text-lg font-semibold">{isEditing ? "Edit Automation" : "Create Automation"}</h2>
          <p className="text-sm text-muted-foreground">Build automated email flows to engage your users</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={isPending} className="gap-2">
            <Save className="h-4 w-4" />
            {isPending ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-hidden flex">
        {/* Left Panel - Flow Builder */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Basic Info */}
          <Card className="bg-card/50 border-border/50">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm flex items-center gap-2">
                <Settings className="h-4 w-4 text-primary" />
                Basic Information
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="name">Automation Name</Label>
                  <Input
                    id="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g., Welcome Series"
                    className="bg-background/50"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="trigger">Trigger</Label>
                  <Select value={triggerType} onValueChange={setTriggerType}>
                    <SelectTrigger className="bg-background/50">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(TRIGGER_TYPES).map(([key, config]) => (
                        <SelectItem key={key} value={key}>
                          <div className="flex items-center gap-2">
                            {TRIGGER_ICONS[key]}
                            <span>{config.label}</span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="description">Description (optional)</Label>
                <Textarea
                  id="description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe what this automation does..."
                  rows={2}
                  className="bg-background/50 resize-none"
                />
              </div>
            </CardContent>
          </Card>

          {/* Trigger Info */}
          <TriggerCard triggerType={triggerType} triggerConfig={triggerConfig} onConfigChange={setTriggerConfig} />

          {/* Flow Steps */}
          <Card className="bg-card/50 border-border/50">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Zap className="h-4 w-4 text-amber-500" />
                  Automation Steps
                </CardTitle>
                <div className="flex items-center gap-1">
                  {(["email", "delay", "condition"] as StepType[]).map((type) => (
                    <Tooltip key={type}>
                      <TooltipTrigger asChild>
                        <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => handleAddStep(type)}>
                          <Plus className="h-3 w-3" />
                          {STEP_CONFIGS[type].icon}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Add {STEP_CONFIGS[type].label}</TooltipContent>
                    </Tooltip>
                  ))}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {steps.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Zap className="h-10 w-10 mx-auto mb-3 opacity-30" />
                  <p className="font-medium">No steps yet</p>
                  <p className="text-sm">Add steps to build your automation flow</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {steps.map((step, index) => (
                    <StepCard
                      // biome-ignore lint/suspicious/noArrayIndexKey: an automation flow step has no id of its own — its position in the ordered steps array is its identity
                      key={index}
                      step={step}
                      index={index}
                      isSelected={selectedStepIndex === index}
                      onSelect={() => setSelectedStepIndex(index)}
                      onRemove={() => handleRemoveStep(index)}
                    />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Result Message */}
          {result && (
            <m.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className={cn(
                "p-4 rounded-xl flex items-center gap-3",
                result.success
                  ? "bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400"
                  : "bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-400",
              )}
            >
              {result.success ? (
                <CheckCircle className="h-5 w-5 flex-shrink-0" />
              ) : (
                <AlertCircle className="h-5 w-5 flex-shrink-0" />
              )}
              <p className="font-medium text-sm">{result.message}</p>
            </m.div>
          )}
        </div>

        {/* Right Panel - Step Editor */}
        <div className="w-80 border-s border-border/50 bg-muted/20 overflow-y-auto">
          {selectedStepIndex !== null && steps[selectedStepIndex] ? (
            <StepEditor
              step={steps[selectedStepIndex]}
              index={selectedStepIndex}
              templates={templates}
              onUpdate={(updates) => handleUpdateStep(selectedStepIndex, updates)}
              onClose={() => setSelectedStepIndex(null)}
            />
          ) : (
            <div className="p-6 text-center text-muted-foreground">
              <FileText className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">Step Editor</p>
              <p className="text-sm">Select a step to edit its details</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
