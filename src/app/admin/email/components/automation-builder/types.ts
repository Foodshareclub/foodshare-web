import type { AutomationFlow, EmailTemplate } from "@/types/automations.types";
import type React from "react";

export interface AutomationBuilderProps {
  flow?: AutomationFlow;
  templates?: EmailTemplate[];
  onClose: () => void;
  onSave?: () => void;
}

export type StepType = "email" | "delay" | "condition" | "action";

export interface StepConfig {
  type: StepType;
  icon: React.ReactNode;
  label: string;
  color: string;
  bgColor: string;
}
