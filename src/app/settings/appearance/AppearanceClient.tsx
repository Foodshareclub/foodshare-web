"use client";

import { Glass } from "@/components/ui/glass";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/utils";
import { ArrowLeft, Check, Contrast, Monitor, Moon, Palette, Sun } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

const APPEARANCE_COPY = {
  backToSettings: "Back to Settings",
  title: "Appearance",
  subtitle: "Customize theme mode and display contrast preferences",
  colorThemeTitle: "Color Theme",
  currentlyDisplayingPrefix: "Currently displaying",
  modeSuffix: "mode",
  themeLegend: "Color theme mode",
  highContrastTitle: "High Contrast Surfaces",
  highContrastDescription: "Increase border and surface separation across cards and controls",
  toggleHighContrastSr: "Toggle high contrast mode",
  osReducedMotionLabel: "OS Reduced Motion preference",
  reducedHonored: "Reduced (honored)",
  standardMotion: "Standard",
} as const;

const THEME_OPTIONS = [
  {
    id: "system",
    label: "System",
    description: "Follow your OS appearance automatically",
    icon: Monitor,
  },
  {
    id: "light",
    label: "Light",
    description: "Bright daytime surface with crisp contrast",
    icon: Sun,
  },
  {
    id: "dark",
    label: "Dark",
    description: "Low-glare warm charcoal surfaces",
    icon: Moon,
  },
] as const;

export function AppearanceClient() {
  const { theme, resolvedTheme, setTheme, contrastMode, setContrastMode } = useTheme();
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-b from-background via-muted/20 to-background pb-12">
      <div className="container mx-auto max-w-3xl px-4 py-6 lg:py-10">
        <div className="mb-6">
          <Link
            href="/settings"
            className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors motion-reduce:transition-none"
          >
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            <span>{APPEARANCE_COPY.backToSettings}</span>
          </Link>
        </div>

        <header className="flex items-center gap-3.5 mb-8">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-pink-500 to-rose-500 text-white shadow-lg shadow-pink-500/20">
            <Palette className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl lg:text-3xl font-bold tracking-tight text-foreground">{APPEARANCE_COPY.title}</h1>
            <p className="text-sm text-muted-foreground">{APPEARANCE_COPY.subtitle}</p>
          </div>
        </header>

        <div className="space-y-6">
          <Glass variant="subtle" className="p-6">
            <div className="mb-4">
              <h2 className="text-base font-semibold text-foreground">{APPEARANCE_COPY.colorThemeTitle}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {`${APPEARANCE_COPY.currentlyDisplayingPrefix} `}
                <span className="font-medium text-foreground capitalize">{resolvedTheme}</span>
                {` ${APPEARANCE_COPY.modeSuffix}`}
              </p>
            </div>

            <fieldset className="grid gap-3 sm:grid-cols-3">
              <legend className="sr-only">{APPEARANCE_COPY.themeLegend}</legend>
              {THEME_OPTIONS.map((option) => {
                const Icon = option.icon;
                const isSelected = theme === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setTheme(option.id)}
                    className={cn(
                      "flex flex-col items-start gap-2 rounded-2xl border p-4 text-start transition-all motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      isSelected
                        ? "border-primary bg-primary/5 shadow-xs"
                        : "border-border/60 bg-card/50 hover:border-border hover:bg-muted/40",
                    )}
                  >
                    <div className="flex w-full items-center justify-between">
                      <Icon
                        className={cn("h-5 w-5", isSelected ? "text-primary" : "text-muted-foreground")}
                        aria-hidden="true"
                      />
                      {isSelected && <Check className="h-4 w-4 text-primary" aria-hidden="true" />}
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-foreground">{option.label}</div>
                      <div className="text-xs text-muted-foreground leading-snug mt-0.5">{option.description}</div>
                    </div>
                  </button>
                );
              })}
            </fieldset>
          </Glass>

          <Glass variant="subtle" className="p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-xl bg-muted text-foreground mt-0.5">
                  <Contrast className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground">{APPEARANCE_COPY.highContrastTitle}</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {APPEARANCE_COPY.highContrastDescription}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={contrastMode === "high"}
                onClick={() => setContrastMode(contrastMode === "high" ? "normal" : "high")}
                className={cn(
                  "inline-flex h-7 min-w-12 shrink-0 items-center rounded-full border px-1 transition-colors motion-reduce:transition-none",
                  contrastMode === "high"
                    ? "border-primary bg-primary justify-end"
                    : "border-border bg-muted justify-start",
                )}
              >
                <span className="size-5 rounded-full bg-background shadow-xs" />
                <span className="sr-only">{APPEARANCE_COPY.toggleHighContrastSr}</span>
              </button>
            </div>

            <div className="pt-3 border-t border-border/50 flex items-center justify-between text-xs text-muted-foreground">
              <span>{APPEARANCE_COPY.osReducedMotionLabel}</span>
              <span className="font-medium text-foreground">
                {prefersReducedMotion ? APPEARANCE_COPY.reducedHonored : APPEARANCE_COPY.standardMotion}
              </span>
            </div>
          </Glass>
        </div>
      </div>
    </div>
  );
}
