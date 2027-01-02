"use client";

import { useState, useTransition } from "react";

import { createAutomationFlow, updateAutomationFlow } from "@/app/actions/automations";
import type { AutomationFlow, AutomationStep } from "@/types/automations.types";
import type { StepType } from "./types";

interface UseAutomationBuilderOptions {
  flow?: AutomationFlow;
  onClose: () => void;
  onSave?: () => void;
}

/**
 * Flow state for the automation builder: form fields, the step list with
 * selection, and the create/update transition. Mirrors the original
 * AutomationBuilder state block exactly — hook order and closure identities
 * preserved (handleAddStep/handleRemoveStep/handleUpdateStep/handleSave are
 * recreated per render, same as the monolith's inline handlers).
 */
export function useAutomationBuilder({ flow, onClose, onSave }: UseAutomationBuilderOptions) {
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null);

  // Form state
  const [name, setName] = useState(flow?.name || "");
  const [description, setDescription] = useState(flow?.description || "");
  const [triggerType, setTriggerType] = useState(flow?.trigger_type || "user_signup");
  const [triggerConfig, setTriggerConfig] = useState<Record<string, unknown>>(flow?.trigger_config || {});
  const [steps, setSteps] = useState<AutomationStep[]>(flow?.steps || []);
  const [selectedStepIndex, setSelectedStepIndex] = useState<number | null>(null);

  const isEditing = !!flow;

  const handleAddStep = (type: StepType): void => {
    const newStep: AutomationStep = {
      type,
      ...(type === "email" && { subject: "", content: "", template_slug: "" }),
      ...(type === "delay" && { delay_minutes: 1440 }),
      ...(type === "condition" && {
        condition: { field: "", operator: "equals", value: "" },
      }),
    };
    setSteps([...steps, newStep]);
    setSelectedStepIndex(steps.length);
  };

  const handleRemoveStep = (index: number): void => {
    setSteps(steps.filter((_, i) => i !== index));
    if (selectedStepIndex === index) {
      setSelectedStepIndex(null);
    } else if (selectedStepIndex !== null && selectedStepIndex > index) {
      setSelectedStepIndex(selectedStepIndex - 1);
    }
  };

  const handleUpdateStep = (index: number, updates: Partial<AutomationStep>): void => {
    setSteps(steps.map((step, i) => (i === index ? { ...step, ...updates } : step)));
  };

  const handleSave = (): void => {
    if (!name.trim()) {
      setResult({ success: false, message: "Please enter a name for the automation" });
      return;
    }
    if (steps.length === 0) {
      setResult({ success: false, message: "Please add at least one step" });
      return;
    }

    setResult(null);
    startTransition(async () => {
      const data = {
        name: name.trim(),
        description: description.trim() || undefined,
        trigger_type: triggerType,
        trigger_config: triggerConfig,
        steps,
      };

      const response = isEditing ? await updateAutomationFlow(flow.id, data) : await createAutomationFlow(data);

      if (response.success) {
        setResult({
          success: true,
          message: isEditing ? "Automation updated!" : "Automation created!",
        });
        onSave?.();
        setTimeout(() => onClose(), 1000);
      } else {
        const errorMsg =
          typeof response.error === "string" ? response.error : response.error?.message || "Failed to save automation";
        setResult({ success: false, message: errorMsg });
      }
    });
  };

  return {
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
  };
}
