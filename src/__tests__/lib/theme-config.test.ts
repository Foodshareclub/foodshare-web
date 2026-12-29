/**
 * Unit tests for src/lib/theme/themeConfig.ts
 *
 * themeConfig is the token engine behind the theme customizer: it turns an
 * accent color + contrast mode + dark-mode flag into the CSS custom properties
 * Tailwind 4 consumes (`--primary`, `--ring`, `--sidebar-*`, …), resolves the
 * seasonal preset for the current month, and owns the preview/cancel lifecycle
 * for hovering theme presets.
 *
 * These tests pin:
 *  - the exact token strings generateAccentCSS/applyAccentColor emit for the
 *    light/dark × normal/high/reduced branches, including the saturation clamp
 *    at 100% and the rounding of multiplier-adjusted saturation;
 *  - the hex ↔ HSL conversion contract (sector coverage, the two saturation
 *    branches, gray handling, missing `#` prefix) and their round-trip;
 *  - the seasonal month → preset mapping, including the shadowing rule that
 *    makes December/January/February resolve to `winter` rather than the
 *    single-month `holiday`/`valentine` presets;
 *  - the previewTheme/cancelPreview lifecycle (class swap, dataset flag,
 *    accent application, restoration on cleanup);
 *  - the color-blindness filter injection (one-time guard, filter ids,
 *    matrix values, cb- class swapping) and the reduced-motion guards.
 *
 * Known defects deliberately NOT pinned here (filed as separate cards):
 *  - hexToHSL can return h=360 (e.g. #ff0001), and hslToHex does not cover
 *    h=360, so the custom-accent round-trip turns near-pure reds black.
 *  - previewTheme captures the "original" DOM state before running a previous
 *    preview's cleanup, so a nested preview (second call without cleanup)
 *    leaves the document in the pre-first-preview state and its returned
 *    cleanup restores an intermediate state.
 */

import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { type ThemePreset } from "@/store/zustand/useUIStore";
import {
  ACCENT_COLORS,
  COLOR_BLINDNESS_MODES,
  CONTRAST_MODES,
  FONT_SCALES,
  SEASONAL_PRESETS,
  THEME_PRESETS,
  applyAccentColor,
  applyColorBlindnessMode,
  applyContrastMode,
  applyFontScale,
  applyReducedMotion,
  cancelPreview,
  enableThemeTransition,
  generateAccentCSS,
  getCurrentColorBlindnessMode,
  getCurrentSeasonalPreset,
  getMotionVariants,
  getReducedMotionSetting,
  hexToHSL,
  hslToHex,
  onReducedMotionChange,
  prefersReducedMotion,
  previewTheme,
  triggerHaptic,
} from "@/lib/theme/themeConfig";

const root = () => document.documentElement;

/** Timestamp captured before any setSystemTime mocking, for afterEach restore. */
const REAL_NOW = Date.now();

const originalMatchMedia = window.matchMedia;

function stubMatchMedia(matches: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  const el = root();
  el.className = "";
  el.removeAttribute("style");
  delete el.dataset.previewMode;
  delete el.dataset.contrast;
  delete el.dataset.colorBlindness;
  delete el.dataset.reducedMotion;
});

afterEach(() => {
  // Reset module-level preview state so a leaked preview cannot leak into the
  // next test. cancelPreview is a no-op when nothing is active.
  cancelPreview();
  window.matchMedia = originalMatchMedia;
  setSystemTime(REAL_NOW);
});

// ============================================================================
// Token generation: generateAccentCSS (pure string contract)
// ============================================================================

describe("generateAccentCSS", () => {
  it("emits the light-mode token contract for the brand accent", () => {
    const css = generateAccentCSS(ACCENT_COLORS.foodshare);
    expect(css).toContain("--accent-hue: 345;");
    expect(css).toContain("--accent-saturation: 100%;");
    expect(css).toContain("--primary: 345 100% 45%;");
    expect(css).toContain("--primary-foreground: 0 0% 100%;");
    expect(css).toContain("--primary-hover: 345 100% 40%;");
    expect(css).toContain("--ring: 345 100% 45%;");
    expect(css).toContain("--sidebar-primary: 345 100% 45%;");
    expect(css).toContain("--sidebar-primary-foreground: 0 0% 100%;");
    expect(css).toContain("--sidebar-ring: 345 100% 45%;");
  });

  it("raises lightness and flips the foreground in dark mode", () => {
    const css = generateAccentCSS(ACCENT_COLORS.foodshare, "normal", true);
    expect(css).toContain("--primary: 345 100% 55%;");
    expect(css).toContain("--primary-hover: 345 100% 60%;");
    expect(css).toContain("--primary-foreground: 240 10% 3.9%;");
    expect(css).toContain("--sidebar-primary-foreground: 240 10% 3.9%;");
  });

  it("scales saturation by the contrast multiplier, rounded and clamped to 100", () => {
    // high: 71 * 1.3 = 92.3 → 92
    expect(generateAccentCSS(ACCENT_COLORS.green, "high")).toContain("--accent-saturation: 92%;");
    // high on a fully saturated accent: 100 * 1.3 = 130 → clamped to 100
    expect(generateAccentCSS(ACCENT_COLORS.foodshare, "high")).toContain("--accent-saturation: 100%;");
    // reduced: 100 * 0.8 = 80
    expect(generateAccentCSS(ACCENT_COLORS.foodshare, "reduced")).toContain("--accent-saturation: 80%;");
    // reduced on green: 71 * 0.8 = 56.8 → 57
    expect(generateAccentCSS(ACCENT_COLORS.green, "reduced")).toContain("--accent-saturation: 57%;");
  });

  it("applies the dark lightness on top of the contrast-adjusted saturation", () => {
    const css = generateAccentCSS(ACCENT_COLORS.green, "high", true);
    expect(css).toContain("--accent-saturation: 92%;");
    expect(css).toContain("--primary: 142 92% 55%;");
    expect(css).toContain("--primary-hover: 142 92% 60%;");
  });
});

// ============================================================================
// Token application: applyAccentColor (DOM contract)
// ============================================================================

describe("applyAccentColor", () => {
  it("writes the light-mode accent tokens to the document root", () => {
    applyAccentColor(ACCENT_COLORS.foodshare);
    const el = root();
    expect(el.style.getPropertyValue("--accent-hue")).toBe("345");
    expect(el.style.getPropertyValue("--accent-saturation")).toBe("100%");
    expect(el.style.getPropertyValue("--primary")).toBe("345 100% 45%");
    expect(el.style.getPropertyValue("--primary-hover")).toBe("345 100% 40%");
    expect(el.style.getPropertyValue("--primary-foreground")).toBe("0 0% 100%");
    expect(el.style.getPropertyValue("--ring")).toBe("345 100% 45%");
    expect(el.style.getPropertyValue("--sidebar-primary")).toBe("345 100% 45%");
    expect(el.style.getPropertyValue("--sidebar-primary-foreground")).toBe("0 0% 100%");
    expect(el.style.getPropertyValue("--sidebar-ring")).toBe("345 100% 45%");
  });

  it("raises lightness and flips the foreground when the dark class is set", () => {
    root().classList.add("dark");
    applyAccentColor(ACCENT_COLORS.foodshare);
    const el = root();
    expect(el.style.getPropertyValue("--primary")).toBe("345 100% 55%");
    expect(el.style.getPropertyValue("--primary-hover")).toBe("345 100% 60%");
    expect(el.style.getPropertyValue("--primary-foreground")).toBe("240 10% 3.9%");
    expect(el.style.getPropertyValue("--sidebar-ring")).toBe("345 100% 55%");
  });

  it("applies the contrast multiplier and clamps saturation to 100%", () => {
    applyAccentColor(ACCENT_COLORS.green, "high"); // 71 * 1.3 = 92.3 → 92
    expect(root().style.getPropertyValue("--accent-saturation")).toBe("92%");
    applyAccentColor(ACCENT_COLORS.foodshare, "high"); // 100 * 1.3 → clamp 100
    expect(root().style.getPropertyValue("--accent-saturation")).toBe("100%");
    applyAccentColor(ACCENT_COLORS.foodshare, "reduced"); // 100 * 0.8 = 80
    expect(root().style.getPropertyValue("--accent-saturation")).toBe("80%");
  });
});

// ============================================================================
// Color conversion: hexToHSL / hslToHex
// ============================================================================

describe("hexToHSL", () => {
  const cases: Array<[string, { h: number; s: number; l: number }]> = [
    ["#ff0000", { h: 0, s: 100, l: 50 }],
    ["#00ff00", { h: 120, s: 100, l: 50 }],
    ["#0000ff", { h: 240, s: 100, l: 50 }],
    ["#ffffff", { h: 0, s: 0, l: 100 }],
    ["#000000", { h: 0, s: 0, l: 0 }],
    ["#808080", { h: 0, s: 0, l: 50 }],
    // Brand pink: exercises the r-max sector with g < b (the +6 wrap).
    ["#FF2D55", { h: 349, s: 100, l: 59 }],
    // l <= 0.5 saturation branch (d / (max + min)), b-max sector.
    ["#123456", { h: 210, s: 65, l: 20 }],
    // l > 0.5 saturation branch (d / (2 - max - min)), no `#` prefix.
    ["abcdef", { h: 210, s: 68, l: 80 }],
  ];

  for (const [hex, expected] of cases) {
    it(`converts ${hex}`, () => {
      expect(hexToHSL(hex)).toEqual(expected);
    });
  }
});

describe("hslToHex", () => {
  const cases: Array<[number, number, number, string]> = [
    [0, 100, 50, "#ff0000"],
    [60, 100, 50, "#ffff00"],
    [120, 100, 50, "#00ff00"],
    [180, 100, 50, "#00ffff"],
    [240, 100, 50, "#0000ff"],
    [300, 100, 50, "#ff00ff"],
    [0, 0, 50, "#808080"],
    [210, 40, 62.5, "#799fc6"],
    [345, 100, 59, "#ff2e62"],
  ];

  for (const [h, s, l, expected] of cases) {
    it(`converts hsl(${h}, ${s}%, ${l}%)`, () => {
      expect(hslToHex(h, s, l)).toBe(expected);
    });
  }

  it("round-trips exact colors through hex → HSL → hex", () => {
    for (const hex of ["#ff0000", "#00ff00", "#0000ff", "#ffffff", "#000000", "#808080"]) {
      const { h, s, l } = hexToHSL(hex);
      expect(hslToHex(h, s, l)).toBe(hex);
    }
  });

  it("round-trips the brand accent within integer rounding", () => {
    const { h, s, l } = hexToHSL("#FF2D55");
    // hslToHex(349, 100, 59) lands one step off #FF2D55; the conversion is
    // lossy at the rounding boundary, not identity.
    expect(hslToHex(h, s, l)).toBe("#ff2e54");
  });
});

// ============================================================================
// Seasonal preset resolution
// ============================================================================

describe("getCurrentSeasonalPreset", () => {
  const monthCases: Array<[number, string]> = [
    [0, "winter"],
    [1, "winter"], // valentine is shadowed by winter (earlier in the array)
    [2, "spring"],
    [3, "spring"],
    [4, "spring"],
    [5, "summer"],
    [6, "summer"],
    [7, "summer"],
    [8, "autumn"],
    [9, "autumn"],
    [10, "autumn"],
    [11, "winter"], // holiday is shadowed by winter
  ];

  for (const [month, presetId] of monthCases) {
    it(`resolves month ${month} to ${presetId}`, () => {
      setSystemTime(new Date(2026, month, 15));
      const preset = getCurrentSeasonalPreset();
      expect(preset?.id).toBe(presetId);
    });
  }

  it("returns a preset for every month of the year", () => {
    for (let month = 0; month < 12; month++) {
      setSystemTime(new Date(2026, month, 15));
      expect(getCurrentSeasonalPreset()).not.toBeNull();
    }
  });
});

// ============================================================================
// Haptic feedback
// ============================================================================

describe("triggerHaptic", () => {
  it("is a no-op when the Vibration API is absent", () => {
    expect(() => triggerHaptic("heavy")).not.toThrow();
  });

  it("maps each style to its vibration pattern, defaulting to light", () => {
    const calls: Array<number | number[]> = [];
    Object.defineProperty(navigator, "vibrate", {
      value: (pattern: number | number[]) => {
        calls.push(pattern);
        return true;
      },
      configurable: true,
      writable: true,
    });
    try {
      triggerHaptic(); // default → light
      triggerHaptic("light");
      triggerHaptic("medium");
      triggerHaptic("heavy");
    } finally {
      delete (navigator as { vibrate?: unknown }).vibrate;
    }
    expect(calls).toEqual([10, 10, 20, [30, 10, 30]]);
  });
});

// ============================================================================
// Font scale
// ============================================================================

describe("applyFontScale", () => {
  it("writes the multiplier to --font-scale and the root font size", () => {
    applyFontScale("xs");
    expect(root().style.getPropertyValue("--font-scale")).toBe("0.875");
    expect(root().style.fontSize).toBe("87.5%");

    applyFontScale("base");
    expect(root().style.getPropertyValue("--font-scale")).toBe("1");
    expect(root().style.fontSize).toBe("100%");

    applyFontScale("xl");
    expect(root().style.getPropertyValue("--font-scale")).toBe("1.25");
    expect(root().style.fontSize).toBe("125%");
  });
});

// ============================================================================
// Preview lifecycle
// ============================================================================

describe("previewTheme / cancelPreview", () => {
  it("applies the dark class for a prefersDark preset and restores on cleanup", () => {
    const cleanup = previewTheme(THEME_PRESETS.midnight, false);
    expect(root().classList.contains("dark")).toBe(true);
    expect(root().dataset.previewMode).toBe("true");
    // midnight's accent is blue (hue 217), dark lightness 55.
    expect(root().style.getPropertyValue("--accent-hue")).toBe("217");
    expect(root().style.getPropertyValue("--primary")).toBe("217 91% 55%");

    cleanup();
    expect(root().classList.contains("dark")).toBe(false);
    expect(root().dataset.previewMode).toBeUndefined();
  });

  it("applies the light class for a non-dark preset", () => {
    const cleanup = previewTheme(THEME_PRESETS.default, false);
    expect(root().classList.contains("light")).toBe(true);
    expect(root().classList.contains("dark")).toBe(false);
    cleanup();
  });

  it("lets an explicit isDark flag override a non-dark preset", () => {
    const cleanup = previewTheme(THEME_PRESETS.default, true);
    expect(root().classList.contains("dark")).toBe(true);
    cleanup();
  });

  it("cancelPreview is a no-op when no preview is active", () => {
    expect(() => cancelPreview()).not.toThrow();
  });

  it("cancelPreview tears down an active preview", () => {
    previewTheme(THEME_PRESETS.sunset, false);
    expect(root().dataset.previewMode).toBe("true");
    cancelPreview();
    expect(root().dataset.previewMode).toBeUndefined();
    expect(root().classList.contains("light")).toBe(false);
    expect(root().classList.contains("dark")).toBe(false);
  });
});

// ============================================================================
// Contrast mode
// ============================================================================

describe("applyContrastMode", () => {
  it("sets the dataset flag and swaps the contrast class", () => {
    applyContrastMode("high");
    expect(root().dataset.contrast).toBe("high");
    expect(root().classList.contains("contrast-high")).toBe(true);

    applyContrastMode("reduced");
    expect(root().dataset.contrast).toBe("reduced");
    expect(root().classList.contains("contrast-high")).toBe(false);
    expect(root().classList.contains("contrast-reduced")).toBe(true);

    applyContrastMode("normal");
    expect(root().dataset.contrast).toBe("normal");
    expect(root().classList.contains("contrast-reduced")).toBe(false);
    expect(root().classList.contains("contrast-high")).toBe(false);
  });
});

// ============================================================================
// Color blindness simulation
// ============================================================================

describe("applyColorBlindnessMode", () => {
  it("injects the SVG filter matrix once and reuses it on later modes", () => {
    applyColorBlindnessMode("protanopia");
    const svgs = document.body.querySelectorAll("svg");
    expect(svgs.length).toBeGreaterThanOrEqual(1);

    const ids = Array.from(document.body.querySelectorAll("filter")).map((f) => f.getAttribute("id"));
    expect(ids).toContain("protanopia-filter");
    expect(ids).toContain("deuteranopia-filter");
    expect(ids).toContain("tritanopia-filter");

    const matrix = document.querySelector("#protanopia-filter feColorMatrix");
    expect(matrix?.getAttribute("type")).toBe("matrix");
    expect(matrix?.getAttribute("values")).toContain("0.567");

    // A second matrix mode must not duplicate the injected SVG.
    applyColorBlindnessMode("deuteranopia");
    expect(document.body.querySelectorAll("svg").length).toBe(svgs.length);
  });

  it("applies the filter url and cb- class for matrix modes, clearing on none", () => {
    applyColorBlindnessMode("tritanopia");
    expect(root().style.filter).toBe("url(#tritanopia-filter)");
    expect(root().classList.contains("cb-tritanopia")).toBe(true);
    expect(root().dataset.colorBlindness).toBe("tritanopia");

    applyColorBlindnessMode("none");
    expect(root().style.filter).toBe("");
    expect(root().classList.contains("cb-tritanopia")).toBe(false);
    expect(root().dataset.colorBlindness).toBe("none");
  });

  it("uses a grayscale filter for achromatopsia without injection or cb- class", () => {
    applyColorBlindnessMode("achromatopsia");
    expect(root().style.filter).toBe("grayscale(100%)");
    expect(root().classList.contains("cb-achromatopsia")).toBe(false);
    expect(root().dataset.colorBlindness).toBe("achromatopsia");
  });

  it("defaults to none and reflects the applied mode", () => {
    expect(getCurrentColorBlindnessMode()).toBe("none");
    applyColorBlindnessMode("deuteranopia");
    expect(getCurrentColorBlindnessMode()).toBe("deuteranopia");
  });
});

// ============================================================================
// Reduced motion
// ============================================================================

describe("reduced motion", () => {
  it("prefersReducedMotion reads the media query", () => {
    expect(prefersReducedMotion()).toBe(false); // setup.ts mock: matches=false
    stubMatchMedia(true);
    expect(prefersReducedMotion()).toBe(true);
  });

  it("onReducedMotionChange subscribes and unsubscribes", () => {
    const listeners: Array<(event: MediaQueryListEvent) => void> = [];
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (_: string, h: (event: MediaQueryListEvent) => void) => {
        listeners.push(h);
      },
      removeEventListener: (_: string, h: (event: MediaQueryListEvent) => void) => {
        const index = listeners.indexOf(h);
        if (index !== -1) listeners.splice(index, 1);
      },
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    const seen: boolean[] = [];
    const unsubscribe = onReducedMotionChange((value) => seen.push(value));
    expect(listeners).toHaveLength(1);

    listeners[0]?.({ matches: true } as MediaQueryListEvent);
    expect(seen).toEqual([true]);

    unsubscribe();
    expect(listeners).toHaveLength(0);
  });

  it("applyReducedMotion toggles the class, duration vars, and dataset flag", () => {
    applyReducedMotion(true);
    expect(root().classList.contains("reduce-motion")).toBe(true);
    expect(root().style.getPropertyValue("--transition-duration")).toBe("0.01ms");
    expect(root().style.getPropertyValue("--animation-duration")).toBe("0.01ms");
    expect(root().dataset.reducedMotion).toBe("true");
    expect(getReducedMotionSetting()).toBe(true);

    applyReducedMotion(false);
    expect(root().classList.contains("reduce-motion")).toBe(false);
    expect(root().style.getPropertyValue("--transition-duration")).toBe("");
    expect(root().dataset.reducedMotion).toBe("false");
    expect(getReducedMotionSetting()).toBe(false);
  });

  it("enableThemeTransition bails out when reduced motion is preferred", () => {
    applyReducedMotion(true); // sets the dataset flag
    enableThemeTransition();
    expect(root().classList.contains("theme-transitioning")).toBe(false);
  });

  it("enableThemeTransition bails out when the media query matches", () => {
    stubMatchMedia(true);
    enableThemeTransition();
    expect(root().classList.contains("theme-transitioning")).toBe(false);
  });

  it("enableThemeTransition adds the class and removes it after the animation window", async () => {
    enableThemeTransition();
    expect(root().classList.contains("theme-transitioning")).toBe(true);
    await Bun.sleep(350);
    expect(root().classList.contains("theme-transitioning")).toBe(false);
  });

  it("getMotionVariants picks the reduced set under either guard", () => {
    expect(getMotionVariants({ a: 1 }, { a: 2 })).toEqual({ a: 1 });

    stubMatchMedia(true);
    expect(getMotionVariants({ a: 1 }, { a: 2 })).toEqual({ a: 2 });

    stubMatchMedia(false);
    applyReducedMotion(true);
    expect(getMotionVariants({ a: 1 }, { a: 2 })).toEqual({ a: 2 });
  });
});

// ============================================================================
// Static configuration invariants
// ============================================================================

describe("configuration invariants", () => {
  it("ACCENT_COLORS covers every non-custom accent with the brand values", () => {
    expect(Object.keys(ACCENT_COLORS).sort()).toEqual([
      "blue",
      "foodshare",
      "green",
      "orange",
      "pink",
      "purple",
      "red",
      "teal",
    ]);
    expect(ACCENT_COLORS.foodshare).toEqual({ name: "foodshare", hue: 345, saturation: 100 });
  });

  it("THEME_PRESETS keys match their ids and cover every non-custom preset", () => {
    const keys = Object.keys(THEME_PRESETS).sort();
    expect(keys).toEqual(["default", "forest", "lavender", "midnight", "ocean", "sunset"]);
    for (const [key, preset] of Object.entries(THEME_PRESETS)) {
      expect(preset.id).toBe(key as ThemePreset);
    }
    expect(THEME_PRESETS.midnight.prefersDark).toBe(true);
    expect(THEME_PRESETS.default.prefersDark).toBeUndefined();
  });

  it("SEASONAL_PRESETS cover all twelve months with valid indices", () => {
    const months = new Set<number>();
    for (const preset of SEASONAL_PRESETS) {
      expect(preset.activeMonths.length).toBeGreaterThan(0);
      for (const month of preset.activeMonths) {
        expect(month).toBeGreaterThanOrEqual(0);
        expect(month).toBeLessThanOrEqual(11);
        months.add(month);
      }
    }
    expect(Array.from(months).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("FONT_SCALES multipliers ascend from a base of 1", () => {
    expect(FONT_SCALES.base.multiplier).toBe(1);
    const multipliers = (["xs", "sm", "base", "lg", "xl"] as const).map((scale) => FONT_SCALES[scale].multiplier);
    expect(multipliers).toEqual([...multipliers].sort((a, b) => a - b));
  });

  it("CONTRAST_MODES multipliers bracket normal", () => {
    expect(CONTRAST_MODES.normal.multiplier).toBe(1);
    expect(CONTRAST_MODES.high.multiplier).toBeGreaterThan(1);
    expect(CONTRAST_MODES.reduced.multiplier).toBeLessThan(1);
  });

  it("COLOR_BLINDNESS_MODES maps none to no filter", () => {
    expect(Object.keys(COLOR_BLINDNESS_MODES)).toHaveLength(5);
    expect(COLOR_BLINDNESS_MODES.none.filter).toBe("none");
    expect(COLOR_BLINDNESS_MODES.achromatopsia.filter).toBe("grayscale(100%)");
  });
});
