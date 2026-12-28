/**
 * Shared types for the EmailContentEditor split.
 *
 * `EmailVisualSettings` and `EmailContentEditorProps` are the component's
 * public surface — the container re-exports them from its own module so the
 * external API stays byte-identical to the pre-split file.
 */

// Types
export interface EmailVisualSettings {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  textColor: string;
  backgroundColor: string;
  linkColor: string;
  headerColor: string;
  buttonColor: string;
  textAlign: "left" | "center" | "right";
  padding: number;
  darkMode: boolean;
  showHeader: boolean;
  showFooter: boolean;
  borderRadius: number;
}

export interface EmailContentEditorProps {
  to: string;
  subject: string;
  html: string;
  onClose: () => void;
  settings?: Partial<EmailVisualSettings>;
  onSettingsChange?: (settings: EmailVisualSettings) => void;
}

export type DeviceType = "desktop" | "tablet" | "mobile";

/**
 * The state bag owned by `useEmailEditor`. Region components (toolbar,
 * preview frame, client header) receive this instead of a dozen individual
 * props — the hook is the single owner of editor state, so nothing drills
 * through a component that does not render it.
 */
export interface EmailEditorController {
  device: DeviceType;
  setDevice: (device: DeviceType) => void;
  settings: EmailVisualSettings;
  updateSettings: (updates: Partial<EmailVisualSettings>) => void;
  resetSettings: () => void;
  showSettings: boolean;
  setShowSettings: (open: boolean) => void;
  zoom: number;
  zoomIn: () => void;
  zoomOut: () => void;
  copied: boolean;
  handleCopyHtml: () => void;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  deviceConfig: { width: number; label: string };
}
