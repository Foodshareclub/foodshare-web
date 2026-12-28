import type { DeviceType, EmailVisualSettings } from "./types";

// Constants
export const DEFAULT_SETTINGS: EmailVisualSettings = {
  fontFamily: "system-ui",
  fontSize: 16,
  lineHeight: 1.6,
  letterSpacing: 0,
  textColor: "#363a57",
  backgroundColor: "#ffffff",
  linkColor: "#ff2d55",
  headerColor: "#ff2d55",
  buttonColor: "#ff2d55",
  textAlign: "left",
  padding: 40,
  darkMode: false,
  showHeader: true,
  showFooter: true,
  borderRadius: 12,
};

export const FONT_FAMILIES = [
  { value: "system-ui", label: "System Default" },
  { value: "Arial, sans-serif", label: "Arial" },
  { value: "Georgia, serif", label: "Georgia" },
  { value: "'Helvetica Neue', sans-serif", label: "Helvetica" },
  { value: "Verdana, sans-serif", label: "Verdana" },
];

export const DEVICE_CONFIGS: Record<DeviceType, { width: number; label: string }> = {
  desktop: { width: 600, label: "Desktop" },
  tablet: { width: 480, label: "Tablet" },
  mobile: { width: 375, label: "Mobile" },
};

export const PRESET_COLORS = [
  "#ff2d55",
  "#e6284d",
  "#00A699",
  "#FC642D",
  "#f59e0b",
  "#10b981",
  "#6366f1",
  "#8b5cf6",
  "#363a57",
  "#64748b",
];
