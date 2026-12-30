"use client";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { CheckCircle } from "lucide-react";
import { Confetti } from "./Confetti";

interface PublishSuccessViewProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  isEditing: boolean;
  scheduledDate?: string;
}

export function PublishSuccessView({ isOpen, onOpenChange, isEditing, scheduledDate }: PublishSuccessViewProps) {
  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent variant="glass" className="max-w-md">
        <Confetti />
        <div className="flex flex-col items-center justify-center py-12 text-center relative z-10">
          <div className="relative">
            <div className="absolute inset-0 animate-ping rounded-full bg-green-400/30" />
            <div className="relative p-4 rounded-full bg-green-500/20">
              <CheckCircle className="h-12 w-12 text-green-500" />
            </div>
          </div>
          <h3 className="mt-6 text-xl font-semibold">{isEditing ? "Listing Updated!" : "Listing Published!"}</h3>
          <p className="mt-2 text-muted-foreground">
            {scheduledDate ? "Your listing is scheduled" : "Your listing is now live"}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
