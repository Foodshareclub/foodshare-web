"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type React from "react";

import type { AutomationStep, EmailTemplate } from "@/types/automations.types";

interface EmailStepEditorProps {
  step: AutomationStep;
  templates: EmailTemplate[];
  onUpdate: (updates: Partial<AutomationStep>) => void;
}

export function EmailStepEditor({ step, templates, onUpdate }: EmailStepEditorProps): React.ReactElement {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label className="text-xs">Template (optional)</Label>
        <Select
          value={step.template_slug || "none"}
          onValueChange={(value) => onUpdate({ template_slug: value === "none" ? undefined : value })}
        >
          <SelectTrigger className="bg-background/50 h-9 text-sm">
            <SelectValue placeholder="Select a template..." />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">No template</SelectItem>
            {templates.map((template) => (
              <SelectItem key={template.slug} value={template.slug}>
                {template.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-xs">Subject Line</Label>
        <Input
          value={step.subject || ""}
          onChange={(e) => onUpdate({ subject: e.target.value })}
          placeholder="Email subject..."
          className="bg-background/50 h-9 text-sm"
        />
      </div>

      <div className="space-y-2">
        <Label className="text-xs">Content Preview</Label>
        <Textarea
          value={step.content || ""}
          onChange={(e) => onUpdate({ content: e.target.value })}
          placeholder="Email content (HTML supported)..."
          rows={6}
          className="bg-background/50 text-sm resize-none"
        />
      </div>
    </div>
  );
}
