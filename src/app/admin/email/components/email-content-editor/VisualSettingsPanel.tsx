"use client";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AlignCenter, AlignLeft, AlignRight, Palette, RotateCcw, Type } from "lucide-react";
import { useState } from "react";

import { FONT_FAMILIES } from "./constants";
import { ColorPicker } from "./ColorPicker";
import type { EmailVisualSettings } from "./types";

// Visual Settings Panel Component
export function VisualSettingsPanel({
  settings,
  onUpdate,
  onReset,
}: {
  settings: EmailVisualSettings;
  onUpdate: (updates: Partial<EmailVisualSettings>) => void;
  onReset: () => void;
}) {
  const [activeTab, setActiveTab] = useState<"typography" | "colors" | "layout">("typography");

  return (
    <div className="divide-y divide-border/50">
      {/* Header */}
      <div className="flex items-center justify-between p-3 bg-muted/30">
        <span className="text-sm font-medium">Visual Settings</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onReset}>
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Reset to defaults</TooltipContent>
        </Tooltip>
      </div>

      {/* Tabs */}
      <div className="p-2">
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)}>
          <TabsList className="w-full h-8 p-0.5 bg-muted/50">
            <TabsTrigger value="typography" className="flex-1 h-7 text-xs gap-1">
              <Type className="h-3 w-3" /> Typography
            </TabsTrigger>
            <TabsTrigger value="colors" className="flex-1 h-7 text-xs gap-1">
              <Palette className="h-3 w-3" /> Colors
            </TabsTrigger>
            <TabsTrigger value="layout" className="flex-1 h-7 text-xs gap-1">
              <AlignLeft className="h-3 w-3" /> Layout
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Tab Content */}
      <div className="p-3 space-y-4">
        {activeTab === "typography" && (
          <>
            <div className="space-y-2">
              <Label className="text-xs">Font Family</Label>
              <Select value={settings.fontFamily} onValueChange={(v) => onUpdate({ fontFamily: v })}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FONT_FAMILIES.map((font) => (
                    <SelectItem key={font.value} value={font.value} className="text-xs">
                      <span style={{ fontFamily: font.value }}>{font.label}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Font Size</Label>
                <span className="text-xs text-muted-foreground tabular-nums">{settings.fontSize}px</span>
              </div>
              <Slider
                value={[settings.fontSize]}
                onValueChange={([v]) => onUpdate({ fontSize: v })}
                min={12}
                max={24}
                step={1}
                className="w-full"
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Line Height</Label>
                <span className="text-xs text-muted-foreground tabular-nums">{settings.lineHeight}</span>
              </div>
              <Slider
                value={[settings.lineHeight]}
                onValueChange={([v]) => onUpdate({ lineHeight: v })}
                min={1.2}
                max={2.2}
                step={0.1}
                className="w-full"
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Letter Spacing</Label>
                <span className="text-xs text-muted-foreground tabular-nums">{settings.letterSpacing}px</span>
              </div>
              <Slider
                value={[settings.letterSpacing]}
                onValueChange={([v]) => onUpdate({ letterSpacing: v })}
                min={-1}
                max={3}
                step={0.1}
                className="w-full"
              />
            </div>
          </>
        )}

        {activeTab === "colors" && (
          <>
            <ColorPicker label="Text Color" value={settings.textColor} onChange={(v) => onUpdate({ textColor: v })} />
            <ColorPicker
              label="Background"
              value={settings.backgroundColor}
              onChange={(v) => onUpdate({ backgroundColor: v })}
            />
            <ColorPicker label="Link Color" value={settings.linkColor} onChange={(v) => onUpdate({ linkColor: v })} />
            <ColorPicker
              label="Header/Footer"
              value={settings.headerColor}
              onChange={(v) => onUpdate({ headerColor: v })}
            />
            <ColorPicker
              label="Button Color"
              value={settings.buttonColor}
              onChange={(v) => onUpdate({ buttonColor: v })}
            />
          </>
        )}

        {activeTab === "layout" && (
          <>
            <div className="space-y-2">
              <Label className="text-xs">Text Alignment</Label>
              <div className="flex gap-1">
                {(["left", "center", "right"] as const).map((align) => (
                  <Button
                    key={align}
                    variant={settings.textAlign === align ? "secondary" : "outline"}
                    size="sm"
                    className="flex-1 h-8"
                    onClick={() => onUpdate({ textAlign: align })}
                  >
                    {align === "left" && <AlignLeft className="h-4 w-4" />}
                    {align === "center" && <AlignCenter className="h-4 w-4" />}
                    {align === "right" && <AlignRight className="h-4 w-4" />}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Content Padding</Label>
                <span className="text-xs text-muted-foreground tabular-nums">{settings.padding}px</span>
              </div>
              <Slider
                value={[settings.padding]}
                onValueChange={([v]) => onUpdate({ padding: v })}
                min={16}
                max={64}
                step={4}
                className="w-full"
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Border Radius</Label>
                <span className="text-xs text-muted-foreground tabular-nums">{settings.borderRadius}px</span>
              </div>
              <Slider
                value={[settings.borderRadius]}
                onValueChange={([v]) => onUpdate({ borderRadius: v })}
                min={0}
                max={24}
                step={2}
                className="w-full"
              />
            </div>
            <Separator className="my-2" />
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Show Header</Label>
                <Switch checked={settings.showHeader} onCheckedChange={(v) => onUpdate({ showHeader: v })} />
              </div>
              <div className="flex items-center justify-between">
                <Label className="text-xs">Show Footer</Label>
                <Switch checked={settings.showFooter} onCheckedChange={(v) => onUpdate({ showFooter: v })} />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
