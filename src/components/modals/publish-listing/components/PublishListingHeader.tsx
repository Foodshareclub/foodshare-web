"use client";

import { Button } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertCircle, BarChart3, CheckCircle, Eye, EyeOff, Loader2, Save, Trash2, X } from "lucide-react";
import type { useListingForm } from "../hooks/useListingForm";
import { QualityScore } from "./QualityScore";

interface PublishListingHeaderProps {
  isEditing: boolean;
  form: ReturnType<typeof useListingForm>;
  showQualityScore: boolean;
  onShowQualityScoreChange: (value: boolean) => void;
  showPreview: boolean;
  onShowPreviewChange: (value: boolean) => void;
  error: string | null;
  onDismissError: () => void;
  uploadProgress: string | null;
}

export function PublishListingHeader({
  isEditing,
  form,
  showQualityScore,
  onShowQualityScoreChange,
  showPreview,
  onShowPreviewChange,
  error,
  onDismissError,
  uploadProgress,
}: PublishListingHeaderProps) {
  return (
    <DialogHeader className="flex-shrink-0 pt-2">
      <div className="flex items-center justify-between">
        <div>
          <DialogTitle className="text-xl font-semibold flex items-center gap-2">
            {isEditing ? "Edit Listing" : "Create New Listing"}
            {form.progress === 100 && (
              <CheckCircle className="h-5 w-5 text-green-500 animate-in zoom-in duration-200" />
            )}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {isEditing ? "Update your listing details below" : "Add photos, a description, and pickup details"}
          </DialogDescription>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onShowQualityScoreChange(!showQualityScore)}
            className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <BarChart3 className="h-4 w-4" />
            <span className="hidden sm:inline text-xs">{form.qualityScore.score}</span>
          </Button>
          {form.isFormValid && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onShowPreviewChange(!showPreview)}
              className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
            >
              {showPreview ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              <span className="hidden sm:inline">{showPreview ? "Hide" : "Preview"}</span>
            </Button>
          )}
        </div>
      </div>

      {showQualityScore && (
        <div className="mt-3">
          <QualityScore
            score={form.qualityScore.score}
            suggestions={form.qualityScore.suggestions}
            onClose={() => onShowQualityScoreChange(false)}
          />
        </div>
      )}

      {!isEditing && form.hasDraft && !form.formData.title && !form.formData.description && (
        <div className="mt-3 p-3 rounded-lg bg-muted/50 flex items-center justify-between text-sm">
          <div className="flex items-center gap-2">
            <Save className="h-4 w-4 text-muted-foreground" />
            <span className="text-muted-foreground">You have a saved draft</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={form.loadDraft} className="h-7 px-2">
              Restore
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={form.clearDraft}
              className="h-7 px-2 text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      {error && (
        <div className="mt-3 p-3 rounded-lg bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-sm">
          <AlertCircle className="h-4 w-4 text-destructive flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-destructive font-medium">{error}</p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onDismissError}
            className="h-6 w-6 p-0 text-destructive/70 hover:text-destructive"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {uploadProgress && (
        <div className="mt-3 p-3 rounded-lg bg-primary/10 border border-primary/20 flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 text-primary animate-spin" />
          <span className="text-primary">{uploadProgress}</span>
        </div>
      )}
    </DialogHeader>
  );
}
