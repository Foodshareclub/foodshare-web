"use client";

/**
 * EmailContentEditor - Production-ready email content editor with visual settings
 * Features:
 * - Real-time preview with device simulation (desktop/tablet/mobile)
 * - Visual settings panel (typography, colors, spacing)
 * - Text manipulation reflected in preview
 * - Dark mode preview support
 * - Email template header/footer with branding
 * - Zoom controls for detailed inspection
 * - Copy HTML functionality
 */

import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { Eye } from "lucide-react";

import { EditorToolbar } from "./email-content-editor/EditorToolbar";
import { EmailPreviewFrame } from "./email-content-editor/EmailPreviewFrame";
import { useEmailEditor } from "./email-content-editor/useEmailEditor";
import type { EmailContentEditorProps } from "./email-content-editor/types";

export type { EmailContentEditorProps, EmailVisualSettings } from "./email-content-editor/types";

// Main Component
export function EmailContentEditor({
  to,
  subject,
  html,
  onClose,
  settings: initialSettings,
  onSettingsChange,
}: EmailContentEditorProps): React.ReactElement {
  const editor = useEmailEditor({ to, subject, html, initialSettings, onSettingsChange });
  const { deviceConfig } = editor;

  return (
    <div className={cn("space-y-4", editor.isFullscreen && "fixed inset-0 z-50 bg-background p-6 overflow-auto")}>
      <EditorToolbar editor={editor} onClose={onClose} />

      <EmailPreviewFrame editor={editor} to={to} subject={subject} html={html} />

      {/* Preview Info */}
      <div className="flex items-center justify-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Eye className="h-3.5 w-3.5" />
          {deviceConfig.label} ({deviceConfig.width}px)
        </span>
        <Separator orientation="vertical" className="h-3" />
        <span>Actual rendering may vary by email client</span>
      </div>
    </div>
  );
}
