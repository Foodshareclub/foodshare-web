# Accessible passkey UX — focus preservation, announcements, keyboard fallbacks (t_5b881294)

Date: 2026-12-15 · Card: `t_5b881294` · Repo: foodshare-web · Rubric: **Passkey Rubric**
("State changes announced; focus survives the OS prompt; keyboard-reachable fallbacks.")

This is the accessibility pass that the conditional-UI card (`t_98f50828`, design record
`passkey-conditional-ui-2026-12-15.md`) explicitly deferred here. That card shipped the
capability-gated button with native keyboard reachability and `aria-busy`, "nothing more".
This card closes the two rubric items that were not covered.

## What this card changes

Only `src/app/auth/login/LoginForm.tsx` (plus a regression test). No new i18n key, no server
change, no change to the ceremony driver.

### 1. Focus survives the OS prompt — the concrete finding

**Before:** the passkey button rendered `disabled={passkeyPending}`. A focused element that
becomes natively `disabled` is blurred by the browser (a disabled control is not focusable),
so the moment the reader activated the button and the OS prompt opened, focus was dumped to
`<body>`. On dismissal the button re-enabled but focus did **not** return — a keyboard and
screen-reader user lost their place and had to tab back through the whole form. That is a
WCAG 2.4.3 (Focus Order) failure and the direct opposite of the rubric.

**After:** the button is never natively disabled. It carries `aria-disabled` + `aria-busy`
(the Button component already emits both; they are passed explicitly) and a re-entry guard in
`handlePasskeyLogin` replaces the `disabled` block. The element stays in the tab order and
keeps focus for the whole lifetime of the OS prompt, so focus survives by construction — no
save/restore dance, no `requestAnimationFrame` focus ping-pong. The disabled _look_ is kept
with an `opacity-50` class while pending; the guard keeps a second Enter/click from
re-triggering a ceremony that is already running.

Reachability of the underlying security posture is unchanged: the button is still
`type="button"` outside any submit path, and the ceremony is still only initiated after a
server-issued challenge.

### 2. State changes announced — the pending transition

The error path was already announced (`role="alert"` region → `errors.signInFailed`, generic).
Success navigates away, which the page load announces. Dismissal stays silent by design (it is
not an error; announcing it would train readers to distrust the form — the conditional-UI
card's rule, kept).

The one state change with no reliable announcement was **pending**: the button text changed to
`loggingIn` and set `aria-busy`, but a focused button's name change is not a guaranteed live
announcement. A visually-hidden `role="status" aria-live="polite" aria-atomic="true"` region now
carries it. It reuses the existing `loggingIn` key, so:

- **no new untranslated key** (the `translations:check` budget ratchet is untouched — verified
  exit 0, and `check:locale-coverage` shows no locale regressed);
- **nothing that can leak identity**: the announcement is the same generic "Logging in…" the
  password path uses. It never names the account, the credential, or whether a passkey exists —
  the discoverable flow's no-username property is preserved in the audible channel too.

The region is rendered before any pending content exists (assistive tech registers a live region
when it appears, and misses content that arrives with it — the same rule `useActionToast`
encodes), and it empties on dismissal so nothing is announced for a silent outcome.

### 3. Keyboard-reachable fallbacks — verified, unchanged

The button is a real `<button type="button">` (tab-reachable, Enter/Space activate), rendered
only after the server probe proves a ceremony is possible, so there is no dead button. The
password form remains the always-present fallback. The regression test asserts the button is a
real `<button>`, `type="button"`, not `tabindex="-1"`, and not natively disabled at rest.

## Security review (this card, as implemented)

- **No enumeration oracle in the audible channel.** The only new announcement is the generic
  `loggingIn` string; the failure announcement remains `errors.signInFailed`. Neither reveals
  whether an account or passkey exists. This was checked against the discoverable flow's
  no-username design — the a11y additions do not reintroduce a hint the flow deliberately omits.
- **No new trust boundary.** The ceremony driver, the challenge handling and the session minting
  are untouched; this card changes only focus/announcement markup around the button.
- **Bot surface unchanged.** The button is still `type="button"` outside any submit path; the
  re-entry guard does not create a new server-reachable state.
- **Availability.** The fix removes a focus trap-adjacent failure (focus dumped to `<body>` on
  a dismissed prompt), which is the passkey flow's only availability regression for AT users.
- **No sensitive logging.** No new log lines; the driver's logging is unchanged.

## Out of scope (unchanged from the conditional-UI card)

- Enrollment / registration of passkeys — `t_a38b24df`.
- Two-passkey enrollment prompt — `t_5173ffae`.
- Recovery when the only passkey is lost — `t_ab9f595a`.
- Rollout measurement — `t_e1bdab33`.
- The GoTrue upgrade + `GOTRUE_PASSKEY_*` env + migration (operator/backend); the feature stays
  dark on production until then, and this card's changes degrade silently with it.

## Gates run (2026-12-15)

- `bun test --ci --isolate` over `passkey-login.test.ts`, `LoginForm.test.tsx`,
  `LoginFormPasskeyA11y.test.tsx`, `auth-flow.test.tsx` — **82 pass / 0 fail**.
- New regression test `LoginFormPasskeyA11y.test.tsx` — 3 pass. **Negative control:** with
  `disabled={passkeyPending}` reintroduced, the focus test fails (`hasAttribute("disabled")`
  is `true`), proving the assertion is not vacuous; the fix was then restored and re-verified.
- `bun run type-check` — exit 0. `bun run lint` (type-check + `check:rtl`) — exit 0.
- `bun run format:check` on the touched files — clean.
- `bun run translations:check` — exit 0 (no new key). `bun run check:locale-coverage` — exit 0,
  no locale regressed.
- `check:i18n-text` (1639) and `check:i18n-attributes` (221) are RED on HEAD too and **unchanged**
  by this card (identical counts before/after) — pre-existing ratchet debt, not introduced here.
