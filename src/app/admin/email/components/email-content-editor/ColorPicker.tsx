"use client";

import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

import { PRESET_COLORS } from "./constants";

// Color Picker Component
export function ColorPicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-xs">{label}</Label>
        <div className="flex items-center gap-2">
          <div className="h-5 w-5 rounded border border-border/50 shadow-sm" style={{ backgroundColor: value }} />
          <span className="text-xs text-muted-foreground font-mono uppercase">{value}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {PRESET_COLORS.map((color) => (
          <button
            type="button"
            key={color}
            className={cn(
              "h-6 w-6 rounded-md border-2 transition-all hover:scale-110",
              value === color ? "border-foreground shadow-md" : "border-transparent",
            )}
            style={{ backgroundColor: color }}
            onClick={() => onChange(color)}
          />
        ))}
        <label className="h-6 w-6 rounded-md border-2 border-dashed border-border/50 flex items-center justify-center cursor-pointer hover:border-primary transition-colors">
          <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="sr-only" />
          <span className="text-[10px] text-muted-foreground">+</span>
        </label>
      </div>
    </div>
  );
}
