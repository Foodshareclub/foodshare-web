"use client";

import { Button } from "@/components/ui/button";
import { FileText, RotateCw, Undo2 } from "lucide-react";
import type { useUndoRedo } from "../hooks/useUndoRedo";
import { SmartTips } from "./SmartTips";
import { TemplatePicker } from "./TemplatePicker";

interface PublishListingToolbarProps {
  category: string;
  showTemplates: boolean;
  onShowTemplatesChange: (value: boolean) => void;
  undoRedo: ReturnType<typeof useUndoRedo>;
  onTemplateSelect: (template: {
    title: string;
    description: string;
    tags: string[];
  }) => void;
  showTips: boolean;
  onDismissTips: () => void;
  categoryTips?: readonly string[];
}

export function PublishListingToolbar({
  category,
  showTemplates,
  onShowTemplatesChange,
  undoRedo,
  onTemplateSelect,
  showTips,
  onDismissTips,
  categoryTips,
}: PublishListingToolbarProps) {
  return (
    <>
      <div className="flex items-center gap-2 flex-wrap">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onShowTemplatesChange(!showTemplates)}
          className="flex items-center gap-1.5"
          disabled={!category}
        >
          <FileText className="h-3.5 w-3.5" />
          Templates
        </Button>

        {(undoRedo.canUndo || undoRedo.canRedo) && (
          <div className="flex items-center gap-1 ms-auto">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={undoRedo.handleUndo}
              disabled={!undoRedo.canUndo}
              className="h-8 w-8 p-0"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={undoRedo.handleRedo}
              disabled={!undoRedo.canRedo}
              className="h-8 w-8 p-0"
              title="Redo (Ctrl+Shift+Z)"
            >
              <RotateCw className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>

      {showTemplates && category && (
        <TemplatePicker
          category={category}
          onSelect={onTemplateSelect}
          onClose={() => onShowTemplatesChange(false)}
        />
      )}

      {showTips && categoryTips && !showTemplates && (
        <SmartTips tips={[...categoryTips]} onDismiss={onDismissTips} />
      )}
    </>
  );
}
