/**
 * Visual-regression subset of the Liquid Glass design system.
 *
 * Single source of truth for two consumers that must never drift:
 *
 *   - `src/app/design-system/page.tsx` renders one cell per entry (keyed by
 *     `id` through its renderer registry);
 *   - `e2e/visual/visual-regression.spec.ts` asserts the rendered gallery DOM
 *     carries exactly these ids, then screenshots every cell in both color
 *     schemes.
 *
 * Scope note: the iOS app's `Sources/FoodShare/Core/Design` inventory is the
 * "137 components" figure quoted on the originating card; Playwright is
 * web-only tooling, so this manifest pins the **web** Liquid Glass surface —
 * the glass utility surfaces from `src/styles/glass.css`, the glass component
 * variants, and the core primitives as rendered in the glass context. Pure
 * motion utilities (`glass-transition`, `glass-fade-in`, `glass-scale-in`,
 * `glass-shimmer`) are deliberately excluded: a screenshot cannot regress a
 * transition, and Playwright freezes animations anyway. See
 * `e2e/visual/BASELINE.md` for the full mapping and re-base rules.
 *
 * Every `id` and `label` is a kebab-case identifier, never prose: the gallery
 * is a QA surface, and identifier-shaped strings are what the i18n-text guard
 * exempts (single-token name shape). Do not add sentences here.
 */

export interface VisualCell {
  /** Unique kebab-case id; becomes the `data-vr-id` hook and the PNG stem. */
  id: string;
  /** Section this cell renders under; kebab-case, rendered as a heading. */
  group: string;
}

export const VISUAL_GROUPS = ["glass-utilities", "glass-components", "primitives"] as const;

export const VISUAL_CELLS: VisualCell[] = [
  // ── glass.css utility surfaces ──────────────────────────────────────────
  { id: "u-glass", group: "glass-utilities" },
  { id: "u-glass-subtle", group: "glass-utilities" },
  { id: "u-glass-prominent", group: "glass-utilities" },
  { id: "u-glass-strong", group: "glass-utilities" },
  { id: "u-glass-overlay", group: "glass-utilities" },
  { id: "u-glass-card", group: "glass-utilities" },
  { id: "u-glass-input", group: "glass-utilities" },
  { id: "u-glass-accent-primary", group: "glass-utilities" },
  { id: "u-glass-accent-orange", group: "glass-utilities" },
  { id: "u-glass-panel", group: "glass-utilities" },
  { id: "u-glass-panel-glow-rose", group: "glass-utilities" },
  { id: "u-glass-panel-glow-amber", group: "glass-utilities" },
  { id: "u-glass-panel-glow-emerald", group: "glass-utilities" },
  { id: "u-glass-panel-glow-sky", group: "glass-utilities" },
  { id: "u-glass-panel-glow-blue", group: "glass-utilities" },

  // ── Glass component variants (ui/glass.tsx cva matrix) ──────────────────
  { id: "c-glass-default", group: "glass-components" },
  { id: "c-glass-subtle", group: "glass-components" },
  { id: "c-glass-prominent", group: "glass-components" },
  { id: "c-glass-strong", group: "glass-components" },
  { id: "c-glass-overlay", group: "glass-components" },
  { id: "c-glass-input", group: "glass-components" },
  { id: "c-glass-accent", group: "glass-components" },
  { id: "c-glass-accent-orange", group: "glass-components" },

  // ── GlassCard intensities (ui/glass-card.tsx) ───────────────────────────
  { id: "c-glass-card-subtle", group: "glass-components" },
  { id: "c-glass-card-medium", group: "glass-components" },
  { id: "c-glass-card-strong", group: "glass-components" },

  // ── GlassButton atom: variants, sizes, disabled ─────────────────────────
  { id: "c-glass-button-primary", group: "glass-components" },
  { id: "c-glass-button-secondary", group: "glass-components" },
  { id: "c-glass-button-outline", group: "glass-components" },
  { id: "c-glass-button-disabled", group: "glass-components" },
  { id: "c-glass-button-sm", group: "glass-components" },
  { id: "c-glass-button-md", group: "glass-components" },
  { id: "c-glass-button-lg", group: "glass-components" },

  // ── Core primitives in the glass context ────────────────────────────────
  { id: "p-button-default", group: "primitives" },
  { id: "p-button-secondary", group: "primitives" },
  { id: "p-button-destructive", group: "primitives" },
  { id: "p-button-outline", group: "primitives" },
  { id: "p-button-ghost", group: "primitives" },
  { id: "p-button-brand", group: "primitives" },
  { id: "p-button-brand-outline", group: "primitives" },
  { id: "p-badge-default", group: "primitives" },
  { id: "p-badge-secondary", group: "primitives" },
  { id: "p-input-default", group: "primitives" },
  { id: "p-input-glass", group: "primitives" },
  { id: "p-skeleton", group: "primitives" },
  { id: "p-separator", group: "primitives" },
  { id: "p-progress", group: "primitives" },
  { id: "p-avatar", group: "primitives" },
  { id: "p-checkbox", group: "primitives" },
  { id: "p-switch", group: "primitives" },
];
