/**
 * Pinning tests for the two themeConfig defects filed from t_396a590b and
 * fixed on t_ae848d8d (src/lib/theme/themeConfig.ts).
 *
 * DEFECT 1 — hue-360 round-trip turned near-pure reds black:
 *   hexToHSL("#ff0001") rounded the hue to exactly 360, and hslToHex's sector
 *   chain covers [0, 360) only, so the round-trip fell through every branch
 *   and rendered #000000. AccentColorPicker swatch backgrounds and the initial
 *   customHex hit this path for custom accents near pure red.
 *   Fix: hexToHSL keeps hue in [0, 360) and hslToHex normalizes h before the
 *   sector chain (defensive on both sides).
 *
 * DEFECT 2 — nested previewTheme captured the baseline before running the
 *   previous preview's cleanup, so the captured "original" state was the
 *   previous preview's DOM state; the nested cleanup later restored that
 *   intermediate state instead of the true pre-preview baseline.
 *   Fix: run the existing previewCleanup() BEFORE capturing originalClass /
 *   originalStyle.
 *
 * The broad themeConfig suite (t_396a590b) deliberately does not pin these
 * behaviors; this file is the regression pin for both fixes.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { THEME_PRESETS, cancelPreview, hexToHSL, hslToHex, previewTheme } from "@/lib/theme/themeConfig";

const BASELINE_CLASS = "light theme-baseline";
const BASELINE_STYLE = "--baseline-marker: 1";

function rootEl(): HTMLElement {
  return document.documentElement;
}

function resetDom(): void {
  cancelPreview();
  rootEl().className = BASELINE_CLASS;
  rootEl().setAttribute("style", BASELINE_STYLE);
  delete rootEl().dataset.previewMode;
}

beforeEach(resetDom);
afterEach(resetDom);

describe("defect 1: hue-360 round-trip (near-pure reds)", () => {
  it("hexToHSL keeps hue in [0, 360) for near-pure reds", () => {
    for (const hex of ["#ff0001", "#fe0102", "#ff0100", "#ff0002", "#fe0001"]) {
      const { h } = hexToHSL(hex);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(360);
    }
  });

  it("hslToHex normalizes hue 360 (and beyond) into the red sector", () => {
    expect(hslToHex(360, 100, 50)).toBe("#ff0000");
    expect(hslToHex(360, 100, 50)).toBe(hslToHex(0, 100, 50));
    expect(hslToHex(720, 100, 50)).toBe("#ff0000");
    expect(hslToHex(-1, 100, 50)).toBe(hslToHex(359, 100, 50));
  });

  it("AccentColorPicker swatch path: hexToHSL→hslToHex round-trip of #ff0001 is not black", () => {
    // Exact path AccentColorPicker uses for swatches / initial customHex:
    // hslToHex(color.hue, color.saturation, 50) after hexToHSL(customHex).
    const { h, s } = hexToHSL("#ff0001");
    const swatch = hslToHex(h, s, 50);
    expect(swatch).not.toBe("#000000");
    expect(swatch).toBe("#ff0000");
  });

  it("round-trip stays non-black across the red boundary neighborhood", () => {
    for (const hex of ["#ff0001", "#fe0102", "#ff0101", "#fd0203"]) {
      const { h, s, l } = hexToHSL(hex);
      expect(hslToHex(h, s, l)).not.toBe("#000000");
    }
  });
});

describe("defect 2: nested previewTheme baseline ordering", () => {
  it("single preview still restores the true baseline on cleanup", () => {
    const cleanup = previewTheme(THEME_PRESETS.default, false);
    expect(rootEl().dataset.previewMode).toBe("true");

    cleanup();
    expect(rootEl().className).toBe(BASELINE_CLASS);
    expect(rootEl().getAttribute("style")).toBe(BASELINE_STYLE);
    expect(rootEl().dataset.previewMode).toBeUndefined();
  });

  it("nested preview: the second cleanup restores the pre-first-preview baseline", () => {
    const cleanupA = previewTheme(THEME_PRESETS.default, false);
    // Nest without running cleanupA — the buggy ordering captured A's DOM
    // state as B's baseline and restored it on B's cleanup.
    const cleanupB = previewTheme(THEME_PRESETS.midnight, true);

    // B's preview is what is applied while nested.
    expect(rootEl().dataset.previewMode).toBe("true");
    expect(rootEl().classList.contains("dark")).toBe(true);

    cleanupB();
    // The true pre-A baseline must survive, not A's intermediate state.
    expect(rootEl().className).toBe(BASELINE_CLASS);
    expect(rootEl().getAttribute("style")).toBe(BASELINE_STYLE);
    expect(rootEl().dataset.previewMode).toBeUndefined();

    // cleanupA is stale after nesting; calling it must not throw.
    cleanupA();
    expect(rootEl().className).toBe(BASELINE_CLASS);
  });

  it("cancelPreview after a nested cleanup is a safe no-op", () => {
    previewTheme(THEME_PRESETS.default, false);
    const cleanupB = previewTheme(THEME_PRESETS.midnight, true);
    cleanupB();
    cancelPreview();
    expect(rootEl().className).toBe(BASELINE_CLASS);
    expect(rootEl().dataset.previewMode).toBeUndefined();
  });
});
