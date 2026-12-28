"use client";

/**
 * useEmailEditor — owns all EmailContentEditor state and handlers.
 *
 * Extracted verbatim from the pre-split component body: the same six
 * `useState` calls in the same order, the same `updateSettings` /
 * `resetSettings` / `handleCopyHtml` closures (including the 2 s copied
 * timeout), plus the derived `deviceConfig`. Region components consume the
 * returned controller bag, so no state drills through a component that does
 * not render it.
 */

import { useState } from "react";

import { DEFAULT_SETTINGS, DEVICE_CONFIGS } from "./constants";
import { generateFullEmailHtml } from "./html-transform";
import type { DeviceType, EmailEditorController, EmailVisualSettings } from "./types";

interface UseEmailEditorOptions {
  to: string;
  subject: string;
  html: string;
  initialSettings?: Partial<EmailVisualSettings>;
  onSettingsChange?: (settings: EmailVisualSettings) => void;
}

export function useEmailEditor({
  to,
  subject,
  html,
  initialSettings,
  onSettingsChange,
}: UseEmailEditorOptions): EmailEditorController {
  const [device, setDevice] = useState<DeviceType>("desktop");
  const [settings, setSettings] = useState<EmailVisualSettings>({
    ...DEFAULT_SETTINGS,
    ...initialSettings,
  });
  const [showSettings, setShowSettings] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [copied, setCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const updateSettings = (updates: Partial<EmailVisualSettings>): void => {
    const newSettings = { ...settings, ...updates };
    setSettings(newSettings);
    onSettingsChange?.(newSettings);
  };

  const resetSettings = (): void => {
    setSettings(DEFAULT_SETTINGS);
    onSettingsChange?.(DEFAULT_SETTINGS);
  };

  const handleCopyHtml = async (): Promise<void> => {
    const fullHtml = generateFullEmailHtml(to, subject, html, settings);
    await navigator.clipboard.writeText(fullHtml);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const zoomIn = (): void => setZoom(Math.min(150, zoom + 10));
  const zoomOut = (): void => setZoom(Math.max(50, zoom - 10));
  const toggleFullscreen = (): void => setIsFullscreen(!isFullscreen);

  const deviceConfig = DEVICE_CONFIGS[device];

  return {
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
    deviceConfig,
  };
}
