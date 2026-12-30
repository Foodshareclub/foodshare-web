# Good Samaritan attestation in the post flow (t_27ad8d44)

Short protection guidance + not-unsafe-at-handover attestation for food posters.
Status: **DRAFT — legal review pending** (same lane as `PRIVACY.md`; the sign-off
block below is the record the acceptance criteria ask for).

## What ships

The listing-creation flow (`/food/new`, `StandardListingFields`) shows a required
checkbox + guidance panel for the food-handover post types. Three catalogue keys
(`safety_attestation_checkbox`, `safety_attestation_guidance`,
`safety_attestation_required`), translated in all 20 non-en locales in the same
change (`translations:check` budget intact).

English copy as served:

| key                           | value                                                                                                                                                                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `safety_attestation_checkbox` | I confirm this food was stored and handled safely, and was not unsafe when handed over.                                                                                                                                                                   |
| `safety_attestation_guidance` | Good Samaritan food donation laws protect donors who share food in good faith. To stay within that protection, the food must be fit to eat at handover: check dates, storage and condition before you post, and describe any known issue in your listing. |
| `safety_attestation_required` | Please confirm the food safety attestation before you post.                                                                                                                                                                                               |

## Alignment to the Good Samaritan Food Donation Act conditions

The Bill Emerson Good Samaritan Food Donation Act (42 U.S.C. §§ 17910–17916)
conditions protection on, and the copy reflects:

1. **Good faith** — "donors who share food in good faith".
2. **Fit for human consumption at the time of donation** — "the food must be fit
   to eat at handover" + the checkbox's "not unsafe when handed over".
3. **Known hazards disclosed** — "describe any known issue in your listing".

The Act itself protects donations **to nonprofit organizations for distribution
to those in need**; a peer-to-peer handover is outside the federal Act's scope in
the US, and the UK has no direct equivalent statute. The copy therefore states
the Act's conditions and the protection they carry **without promising statutory
immunity** for this platform's handovers — jurisdictional precision is the legal
reviewer's call, which is why this doc carries a sign-off block.

## Scope decision

Attestation applies to the post types whose posters hand over food:
`food`, `fridge`, `foodbank`, `vegan` (`FOOD_POST_TYPES` in
`src/app/food/new/components/types.ts`). `thing`/`borrow`/`wanted` move objects,
`volunteer`/`challenge` are not handovers. Widening the list is a trust-safety
decision, not a UX tweak.

## Enforcement posture (honest status)

The gate is **client-side only** (`handleSubmit` in `NewProductForm.tsx`): a
poster cannot submit a food listing without ticking the box through the web UI.
The attestation is **not persisted server-side** — `createProduct` carries no
attestation field and `posts` has no attestation column, so there is no
evidence-of-attestation record today. Persisting it (posts column + RPC/RLS
choke-point gate + app parity) is the follow-up enforcement lane; until then
this is awareness + deterrence copy, not an audit trail.

## Legal review sign-off

- Status: **pending**
- Reviewer: —
- Date: —
- Verdict: —
- Required changes: —

<!-- Record the operator/legal reviewer's verdict here (name, date, verdict,
     any copy amendments). Do not mark approved without a named reviewer. -->

## Verification (t_27ad8d44, 2026-12-16)

- `bun run translations:check` — exit 0 (all 21 locales within budget; 3 new
  keys translated in all 20 non-en locales in the same change).
- `bun run check:locale-coverage -- --write-baseline` — prescribed re-baseline
  after the 3 translated keys lowered every locale's byte-identical share;
  gate re-run exit 0.
- `bun test --isolate src/__tests__/components/NewProductForm.test.tsx` —
  7 pass / 0 fail (attestation renders for food types, absent for thing and
  volunteer, `requiresSafetyAttestation` scope table).
- Pre-existing red at HEAD, not this change: `check:i18n-text` (1636 hardcoded
  strings, per-file ratchet unchanged) and `check:rtl` — both fail identically
  on a clean main checkout.

## Re-landing + security review (2026-12-30) — NOT legal sign-off

The original commit `6b476872` (2026-12-16) was ff-merged to a local main
that never reached `origin/main`; it was re-applied cleanly on
`origin/main` `f5de6a9b` (sibling use-by/allergen work preserved; locale
values byte-identical to the original blob; baseline re-written via the
gate's prescribed `--write-baseline`). Re-verified: `translations:check`
exit 0, `check:i18n-attributes` exit 0, `check:locale-coverage` exit 0
after re-baseline, `NewProductForm.test.tsx` 17 pass / 0 fail (baseline
13/0; the 3 pre-existing submit tests now tick the checkbox), fmt-check
exit 0. `type-check` exits 2 with a pre-existing `leaflet-geosearch`
error in `SearchMenu.tsx`, identical on clean `origin/main`.

Security review (cybersecurity, 2026-12-30): the copy makes no immunity
promise and the Act-condition mapping above is accurate as a statement of
conditions. The gate is still client-side only — `createProduct`
(`src/app/actions/products.ts`) accepts no attestation field, so the
checkbox can be bypassed by calling the server action directly; there is
no evidence-of-attestation record. Severity MEDIUM (deterrence bypass,
no data/privilege gain). Persistence + server-side gate remain the
follow-up card `t_8bec708f`. **Legal sign-off is still pending** — this
section is a security review, not a legal approval, and the sign-off
block above is unchanged.
