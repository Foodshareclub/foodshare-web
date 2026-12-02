# Components barrel index audit (Phase A-1)

Audit of `src/components/index.ts` — the app-level barrel re-exporting components.

Date: 2026-12-02. Scope: naming convention, doc comments per block, duplicate
bindings, and dead exports pointing at removed files. No exports were added or
removed.

## Result

| Check                                                                  | Result                                                                                                                            |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Export statements                                                      | 60                                                                                                                                |
| Re-exported bindings                                                   | 69                                                                                                                                |
| Naming convention (`{ default as X }` for default-exported components) | Compliant — 26 `default as X` + 43 named                                                                                          |
| Doc comment above each block                                           | Compliant — 15 blocks, each preceded by a `// <section>` + `/** … */`                                                             |
| Duplicate binding names                                                | None                                                                                                                              |
| Dead exports / missing target files                                    | None — all 69 bindings resolve to an existing file (incl. directory imports via `index.ts`: `./ErrorBoundary`, `./header/navbar`) |
| `bun run tsrs --noEmit`                                                | exit 0                                                                                                                            |

## Gaps / observations

1. **Typecheck baseline** — `bun run tsrs --noEmit` failed with ~3,300 errors,
   all under the gitignored `artifacts/` scratch-backup directory (e.g.
   `artifacts/backend-mirror-delivery-*/...`,
   `artifacts/web-main-preserve-*/...`), which the tsconfig `include: **/*.ts`
   pulled into the program. `src/` had 0 errors. `tsconfig.json` now excludes
   `artifacts/**` (same pattern as the existing `supabase/**` / `e2e/__tmp/**`
   scratch exclusions). No source files were modified.
2. **Typo in filename (pre-existing, not fixed):** `src/components/volunteerCard/VolonterCards.tsx`
   exports `VolunteerCards`. The barrel re-exports the correct name; the file
   name carries the "Volonter" typo. Worth a rename in a follow-up.
3. **Internal symbol typo (pre-existing, not fixed):** `src/components/modals/NavDrawer.tsx`
   declares its default export internally as `NawDrawer` (barrel re-exports it as
   `NavDrawer`, so the public API is correct).
4. **Trailing note block (harmless):** the file ends with a comment about glass
   utilities (`// Glass utilities — Use Tailwind classes …`) with no exports —
   intentional doc, not a barrel section.
5. **`OneVolunteer` not exported (intentional):** the barrel comment notes
   `OneVolunteer` is a Server Component and must be imported directly from
   `./volunteerCard/OneVolunteer`. No export added.
6. Follow-up for Phase B+ (not this card): several `default`-exported components
   exist in `src/components/*` that are not re-exported by the barrel
   (e.g. `LocationPermissionBanner`, `OpenStatus`, `StorageErrorBanner`).
   Per the task constraint, no new exports were added; this is a scoping note.

## Verification

- Parse-and-resolve script: all 60 export statements parsed; 69 bindings
  checked against target files (`.tsx`/`.ts`/directory `index.ts`); default-as
  bindings verified to have `export default` in their source; named bindings
  verified to have a matching `export` in their source.
- `bun run tsrs --noEmit` → exit 0 (after tsconfig exclusion; 0 errors in `src/`).
