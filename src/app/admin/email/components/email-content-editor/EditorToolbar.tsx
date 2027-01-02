"use client";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  Check,
  ChevronDown,
  Copy,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Settings2,
  Smartphone,
  Sun,
  Tablet,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { DEVICE_CONFIGS } from "./constants";
import { VisualSettingsPanel } from "./VisualSettingsPanel";
import type { DeviceType, EmailEditorController } from "./types";

interface EditorToolbarProps {
  editor: EmailEditorController;
  onClose: () => void;
}

export function EditorToolbar({ editor, onClose }: EditorToolbarProps) {
  const {
    device,
    setDevice,
    settings,
    updateSettings,
    resetSettings,
    showSettings,
    setShowSettings,
    zoom,
    zoomIn,
    zoomOut,
    copied,
    handleCopyHtml,
    isFullscreen,
    toggleFullscreen,
  } = editor;

  const deviceIcons = {
    desktop: <Monitor className="h-4 w-4" />,
    tablet: <Tablet className="h-4 w-4" />,
    mobile: <Smartphone className="h-4 w-4" />,
  };

  return (
    <div className="flex items-center justify-between gap-4 flex-wrap">
      {/* Device Selector */}
      <div className="flex items-center gap-1 p-1 rounded-lg bg-muted/50">
        {(Object.keys(DEVICE_CONFIGS) as DeviceType[]).map((key) => (
          <Tooltip key={key}>
            <TooltipTrigger asChild>
              <Button
                variant={device === key ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setDevice(key)}
                className="gap-2 h-8"
              >
                {deviceIcons[key]}
                <span className="hidden sm:inline">{DEVICE_CONFIGS[key].label}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{DEVICE_CONFIGS[key].label} Preview</TooltipContent>
          </Tooltip>
        ))}
      </div>

      {/* Zoom Controls */}
      <div className="flex items-center gap-1 p-1 rounded-lg bg-muted/50">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={zoomOut} disabled={zoom <= 50}>
              <ZoomOut className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Zoom Out</TooltipContent>
        </Tooltip>
        <span className="text-xs font-medium tabular-nums w-12 text-center">{zoom}%</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={zoomIn} disabled={zoom >= 150}>
              <ZoomIn className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Zoom In</TooltipContent>
        </Tooltip>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2">
        <Popover open={showSettings} onOpenChange={setShowSettings}>
          <PopoverTrigger asChild>
            <Button variant={showSettings ? "secondary" : "outline"} size="sm" className="gap-2">
              <Settings2 className="h-4 w-4" />
              <span className="hidden sm:inline">Visual Settings</span>
              <ChevronDown className={cn("h-3 w-3 transition-transform", showSettings && "rotate-180")} />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-0">
            <VisualSettingsPanel settings={settings} onUpdate={updateSettings} onReset={resetSettings} />
          </PopoverContent>
        </Popover>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8"
              onClick={() => updateSettings({ darkMode: !settings.darkMode })}
            >
              {settings.darkMode ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{settings.darkMode ? "Light" : "Dark"} Mode Preview</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="icon" className="h-8 w-8" onClick={handleCopyHtml}>
              {copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{copied ? "Copied!" : "Copy HTML"}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="icon" className="h-8 w-8" onClick={toggleFullscreen}>
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{isFullscreen ? "Exit Fullscreen" : "Fullscreen"}</TooltipContent>
        </Tooltip>

        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
