/**
 * UI Store (Zustand)
 * Manages application-wide UI state with persistence
 * Replaces Redux ui slice
 */

import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

const dummyStorage: StateStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

// ============================================================================
// Types
// ============================================================================

export interface Coordinates {
  latitude: number;
  longitude: number;
  accuracy?: number;
  source?: "gps" | "ip" | "cookie" | "manual";
  approximate?: boolean;
  city?: string;
  country?: string;
}

export type Theme = "light" | "dark" | "system";

export interface ThemeSchedule {
  enabled: boolean;
  lightStart: string; // "07:00"
  darkStart: string; // "19:00"
}

export type AccentColor =
  | "foodshare" // Brand color #FF2D55
  | "green"
  | "blue"
  | "purple"
  | "pink"
  | "orange"
  | "teal"
  | "red"
  | "custom";

export type ContrastMode = "normal" | "high" | "reduced";

export type ThemePreset = "default" | "midnight" | "forest" | "sunset" | "ocean" | "lavender" | "custom";

export interface AccentColorConfig {
  name: AccentColor;
  hue: number;
  saturation: number;
  customHex?: string;
}

export type ThemeTransition = "instant" | "smooth" | "radial";

export type DistanceUnit = "km" | "miles";

// ============================================================================
// Default Values
// ============================================================================

// Brand color: #FF2D55 = HSL(345, 100%, 59%)
const defaultAccentColor: AccentColorConfig = {
  name: "foodshare",
  hue: 345,
  saturation: 100,
};

// ============================================================================
// Store Interface
// ============================================================================

interface UIState {
  // Language
  language: string;
  setLanguage: (language: string) => void;

  // Location
  userLocation: Coordinates | null;
  setUserLocation: (location: Coordinates) => void;
  clearUserLocation: () => void;

  // Geo Distance Filter (for product search radius)
  geoDistance: number | null;
  setGeoDistance: (distance: number | null) => void;

  // The active listing tab's effective search scope, published by HomeClient
  // so the header can show the radius that was actually searched.
  tabSearch: { radiusMeters: number; country: string | null } | null;
  setTabSearch: (search: { radiusMeters: number; country: string | null } | null) => void;

  // Distance Unit Preference
  distanceUnit: DistanceUnit;
  setDistanceUnit: (unit: DistanceUnit) => void;

  // Theme
  theme: Theme;
  setTheme: (theme: Theme) => void;

  // Theme Schedule
  themeSchedule: ThemeSchedule;
  setThemeSchedule: (schedule: Partial<ThemeSchedule>) => void;

  // Theme Transition
  themeTransition: ThemeTransition;
  setThemeTransition: (transition: ThemeTransition) => void;

  // Accent Color
  accentColor: AccentColorConfig;
  setAccentColor: (color: AccentColorConfig) => void;

  // Contrast Mode
  contrastMode: ContrastMode;
  setContrastMode: (mode: ContrastMode) => void;

  // Theme Preset
  themePreset: ThemePreset;
  setThemePreset: (preset: ThemePreset) => void;

  // Accessibility
  reducedMotion: boolean;
  setReducedMotion: (reduced: boolean) => void;

  // Apply complete preset
  applyThemePreset: (config: {
    preset: ThemePreset;
    theme?: Theme;
    accentColor: AccentColorConfig;
    contrastMode?: ContrastMode;
  }) => void;

  // Reset to defaults
  reset: () => void;
}

// ============================================================================
// Store Implementation
// ============================================================================

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      // Language
      language: "en",
      setLanguage: (language) => set({ language }),

      // Location
      userLocation: null,
      setUserLocation: (location) => set({ userLocation: location }),
      clearUserLocation: () => set({ userLocation: null }),

      // Geo Distance Filter
      geoDistance: null,
      setGeoDistance: (distance) => set({ geoDistance: distance }),

      // Active listing tab scope (not persisted)
      tabSearch: null,
      setTabSearch: (search) => set({ tabSearch: search }),

      // Distance Unit
      distanceUnit: "km",
      setDistanceUnit: (unit) => set({ distanceUnit: unit }),

      // Theme
      theme: "system",
      setTheme: (theme) => set({ theme }),

      // Theme Schedule
      themeSchedule: {
        enabled: false,
        lightStart: "07:00",
        darkStart: "19:00",
      },
      setThemeSchedule: (schedule) =>
        set((state) => ({
          themeSchedule: { ...state.themeSchedule, ...schedule },
        })),

      // Theme Transition
      themeTransition: "radial",
      setThemeTransition: (transition) => set({ themeTransition: transition }),

      // Accent Color
      accentColor: defaultAccentColor,
      setAccentColor: (color) =>
        set({
          accentColor: color,
          themePreset: "custom", // Switch to custom when manually changing
        }),

      // Contrast Mode
      contrastMode: "normal",
      setContrastMode: (mode) => set({ contrastMode: mode }),

      // Theme Preset
      themePreset: "default",
      setThemePreset: (preset) => set({ themePreset: preset }),

      // Accessibility
      reducedMotion: false,
      setReducedMotion: (reduced) => set({ reducedMotion: reduced }),

      // Apply complete preset
      applyThemePreset: ({ preset, theme, accentColor, contrastMode }) =>
        set((state) => ({
          themePreset: preset,
          accentColor,
          theme: theme ?? state.theme,
          contrastMode: contrastMode ?? state.contrastMode,
        })),

      // Reset
      reset: () =>
        set({
          language: "en",
          userLocation: null,
          geoDistance: null,
          tabSearch: null,
          distanceUnit: "km",
          theme: "system",
          themeSchedule: {
            enabled: false,
            lightStart: "07:00",
            darkStart: "19:00",
          },
          themeTransition: "radial",
          accentColor: defaultAccentColor,
          contrastMode: "normal",
          themePreset: "default",
          reducedMotion: false,
        }),
    }),
    {
      name: "foodshare-ui",
      version: 3, // v3: Add distance unit preference
      storage: createJSONStorage(() => (typeof window !== "undefined" ? window.localStorage : dummyStorage)),
      partialize: (state) => ({
        // Only persist these fields
        language: state.language,
        distanceUnit: state.distanceUnit,
        theme: state.theme,
        themeSchedule: state.themeSchedule,
        themeTransition: state.themeTransition,
        accentColor: state.accentColor,
        contrastMode: state.contrastMode,
        themePreset: state.themePreset,
        reducedMotion: state.reducedMotion,
        // Note: userLocation is NOT persisted (privacy)
      }),
      migrate: (persistedState, version) => {
        const state = persistedState as Record<string, unknown>;

        // Migration from v1 to v2: Reset accent color to brand pink
        if (version < 2) {
          state.accentColor = defaultAccentColor;
          state.themePreset = "default";
        }

        // Migration from v2 to v3: Add distance unit
        if (version < 3) {
          state.distanceUnit = "km";
        }

        return persistedState as UIState;
      },
    },
  ),
);

// ============================================================================
// Selectors (pure functions for use with useUIStore)
// ============================================================================

export const selectTheme = (state: UIState) => state.theme;
export const selectAccentColor = (state: UIState) => state.accentColor;
export const selectUserLocation = (state: UIState) => state.userLocation;
export const selectLanguage = (state: UIState) => state.language;
export const selectReducedMotion = (state: UIState) => state.reducedMotion;
export const selectGeoDistance = (state: UIState) => state.geoDistance;
export const selectDistanceUnit = (state: UIState) => state.distanceUnit;
export const selectTabSearch = (state: UIState) => state.tabSearch;

// ============================================================================
// Custom Hooks (convenience hooks for common selections)
// ============================================================================

export const useTheme = () => useUIStore(selectTheme);
export const useAccentColor = () => useUIStore(selectAccentColor);
export const useUserLocationUI = () => useUIStore(selectUserLocation);
export const useLanguage = () => useUIStore(selectLanguage);
export const useReducedMotion = () => useUIStore(selectReducedMotion);
export const useGeoDistance = () => useUIStore(selectGeoDistance);
export const useDistanceUnit = () => useUIStore(selectDistanceUnit);
