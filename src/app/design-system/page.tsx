import type { Metadata } from "next";
import type { ReactNode } from "react";

import { GlassButton } from "@/components/atoms/GlassButton";
// Deep imports, never the `@/components/ui` barrel: the barrel pulls all 56
// ui modules (plus their dependency trees) into this route and blew the
// first-load budget (560KB gzip vs the 475KB worst-route ceiling — the
// bundle gate's trap #1). The intensity-based GlassCard is not in the barrel
// at all; existing consumers deep-import it the same way.
import { GlassCard } from "@/components/ui/glass-card";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Glass } from "@/components/ui/glass";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";

import { VISUAL_CELLS, VISUAL_GROUPS } from "./manifest";

/**
 * Design-system gallery — the Liquid Glass visual-regression surface.
 *
 * QA-only: noindex, robots-disallowed, no navigation links, no dynamic data.
 * Every cell is a fixed-size box with a deterministic local backdrop, so the
 * element screenshots in `e2e/visual/` are stable across runs and machines.
 * Cell ids come from `./manifest.ts` — the single source of truth shared with
 * the spec.
 *
 * Labels are rendered from the cell id as expressions, never as literal JSX
 * text: this file must stay at zero `check:i18n-text` findings (a new file on
 * the ratchet baseline is required to have none), and the id doubles as the
 * label, which is what a QA surface wants anyway.
 */

export const metadata: Metadata = {
  title: "design-system",
  robots: { index: false, follow: false },
};

/**
 * Cell content registry, keyed by manifest id. The `id` argument is the cell's
 * own id, rendered as its label — keep every label an expression of it.
 */
const CELL_CONTENT: Record<string, (id: string) => ReactNode> = {
  // glass.css utility surfaces (literal class names so Tailwind scans them)
  "u-glass": () => <div className="glass h-20 w-56" />,
  "u-glass-subtle": () => <div className="glass-subtle h-20 w-56" />,
  "u-glass-prominent": () => <div className="glass-prominent h-20 w-56" />,
  "u-glass-strong": () => <div className="glass-strong h-20 w-56" />,
  "u-glass-overlay": () => <div className="glass-overlay h-20 w-56" />,
  "u-glass-card": () => <div className="glass-card h-20 w-56" />,
  "u-glass-input": () => <div className="glass-input h-20 w-56" />,
  "u-glass-accent-primary": () => <div className="glass-accent-primary h-20 w-56" />,
  "u-glass-accent-orange": () => <div className="glass-accent-orange h-20 w-56" />,
  "u-glass-panel": () => <div className="glass-panel h-20 w-56" />,
  "u-glass-panel-glow-rose": () => <div className="glass-panel glass-panel-glow-rose h-20 w-56" />,
  "u-glass-panel-glow-amber": () => <div className="glass-panel glass-panel-glow-amber h-20 w-56" />,
  "u-glass-panel-glow-emerald": () => <div className="glass-panel glass-panel-glow-emerald h-20 w-56" />,
  "u-glass-panel-glow-sky": () => <div className="glass-panel glass-panel-glow-sky h-20 w-56" />,
  "u-glass-panel-glow-blue": () => <div className="glass-panel glass-panel-glow-blue h-20 w-56" />,

  // Glass component variants (ui/glass.tsx cva matrix)
  "c-glass-default": (id) => (
    <Glass variant="default" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),
  "c-glass-subtle": (id) => (
    <Glass variant="subtle" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),
  "c-glass-prominent": (id) => (
    <Glass variant="prominent" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),
  "c-glass-strong": (id) => (
    <Glass variant="strong" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),
  "c-glass-overlay": (id) => (
    <Glass variant="overlay" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),
  "c-glass-input": (id) => (
    <Glass variant="input" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),
  "c-glass-accent": (id) => (
    <Glass variant="accent" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),
  "c-glass-accent-orange": (id) => (
    <Glass variant="accent-orange" className="flex h-20 w-56 items-center justify-center">
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
    </Glass>
  ),

  // GlassCard intensities (ui/glass-card.tsx)
  "c-glass-card-subtle": (id) => (
    <GlassCard intensity="subtle" className="w-56">
      <div className="p-4">
        <span className="font-mono text-xs">{id}</span>
      </div>
    </GlassCard>
  ),
  "c-glass-card-medium": (id) => (
    <GlassCard intensity="medium" className="w-56">
      <div className="p-4">
        <span className="font-mono text-xs">{id}</span>
      </div>
    </GlassCard>
  ),
  "c-glass-card-strong": (id) => (
    <GlassCard intensity="strong" className="w-56">
      <div className="p-4">
        <span className="font-mono text-xs">{id}</span>
      </div>
    </GlassCard>
  ),

  // GlassButton atom (components/atoms/GlassButton.tsx)
  "c-glass-button-primary": (id) => <GlassButton variant="primary">{id}</GlassButton>,
  "c-glass-button-secondary": (id) => <GlassButton variant="secondary">{id}</GlassButton>,
  "c-glass-button-outline": (id) => <GlassButton variant="outline">{id}</GlassButton>,
  "c-glass-button-disabled": (id) => (
    <GlassButton variant="primary" disabled>
      {id}
    </GlassButton>
  ),
  "c-glass-button-sm": (id) => (
    <GlassButton variant="primary" size="sm">
      {id}
    </GlassButton>
  ),
  "c-glass-button-md": (id) => (
    <GlassButton variant="primary" size="md">
      {id}
    </GlassButton>
  ),
  "c-glass-button-lg": (id) => (
    <GlassButton variant="primary" size="lg">
      {id}
    </GlassButton>
  ),

  // Core primitives in the glass context
  "p-button-default": (id) => <Button>{id}</Button>,
  "p-button-secondary": (id) => <Button variant="secondary">{id}</Button>,
  "p-button-destructive": (id) => <Button variant="destructive">{id}</Button>,
  "p-button-outline": (id) => <Button variant="outline">{id}</Button>,
  "p-button-ghost": (id) => <Button variant="ghost">{id}</Button>,
  "p-button-brand": (id) => <Button variant="brand">{id}</Button>,
  "p-button-brand-outline": (id) => <Button variant="brand-outline">{id}</Button>,
  "p-badge-default": (id) => <Badge>{id}</Badge>,
  "p-badge-secondary": (id) => <Badge variant="secondary">{id}</Badge>,
  "p-input-default": () => <Input className="w-56" />,
  "p-input-glass": () => <Input variant="glass" className="w-56" />,
  "p-skeleton": () => <Skeleton className="h-4 w-56" />,
  "p-separator": () => <Separator className="w-56" />,
  "p-progress": () => <Progress value={60} className="w-56" />,
  "p-avatar": () => (
    <Avatar className="h-12 w-12">
      <AvatarFallback>FS</AvatarFallback>
    </Avatar>
  ),
  "p-checkbox": () => <Checkbox defaultChecked />,
  "p-switch": () => <Switch defaultChecked />,
};

export default function DesignSystemPage() {
  // The root layout already provides the single <main id="main-content">;
  // this wrapper is a plain container, not a second landmark.
  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-12">
      {VISUAL_GROUPS.map((group) => (
        <section key={group} className="mb-12">
          <h2 className="mb-6 font-mono text-sm text-muted-foreground">{group}</h2>
          <div className="flex flex-wrap gap-6">
            {VISUAL_CELLS.filter((cell) => cell.group === group).map((cell) => {
              const render = CELL_CONTENT[cell.id];
              return (
                <figure
                  key={cell.id}
                  data-vr-id={cell.id}
                  className="relative h-36 w-72 shrink-0 overflow-hidden rounded-2xl border border-border/50"
                >
                  {/* Deterministic local backdrop: the glass blur samples
                      this, so every cell renders against identical content
                      and screenshots stay stable regardless of scroll. */}
                  <div
                    aria-hidden
                    className="absolute inset-0 bg-gradient-to-br from-brand/25 via-background to-brand-teal/25"
                  />
                  <div aria-hidden className="absolute -end-8 -top-8 h-28 w-28 rounded-full bg-brand/40 blur-2xl" />
                  <div
                    aria-hidden
                    className="absolute -bottom-8 -start-8 h-24 w-24 rounded-full bg-brand-orange/30 blur-2xl"
                  />
                  <div className="relative flex h-full items-center justify-center p-4">
                    {render ? render(cell.id) : null}
                  </div>
                  <figcaption className="absolute bottom-1 end-2 font-mono text-[10px] text-muted-foreground">
                    {cell.id}
                  </figcaption>
                </figure>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
