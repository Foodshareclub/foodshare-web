# Passkey conditional UI on the login form — design + security record (t_98f50828)

Date: 2026-12-15 · Card: `t_98f50828` (WebAuthn conditional UI / passkey autofill) · Repo: foodshare-web

## What this card delivers

The login form (`src/app/auth/login/LoginForm.tsx`) offers passkey sign-in with
**immediate mediation**: on page load, where the platform supports conditional
UI, the OS passkey prompt appears with **no username entry and no click** — the
discoverable-credential flow identifies the account from the credential itself.
A visible "Use a passkey" button is the explicit fallback (browsers without
conditional mediation — Safari, Firefox — and keyboard/screen-reader users).

Everything is capability-gated: the affordances render only after the auth
server proves it can run a ceremony. On a server that cannot, the password form
is the only visible path — no dead button, no error, no 404 in the reader's face.

## Why the feature is dark on production today (measured, not assumed)

- The estate's self-hosted GoTrue is pinned at **v2.186.0**
  (`foodshare-backend/compose.yaml:196,199`). The `/passkeys/*` routes were
  introduced in **v2.189.0** (`internal/api/passkey_*.go` first appear in the
  v2.189.0 tree; absent in v2.186.0/v2.187.0).
- Live probe (2026-12-15, anon key, production origin):
  `POST https://api.foodshare.club/auth/v1/passkeys/authentication/options`
  → **HTTP 404** (`404 page not found`). The production server has no passkey
  endpoints, so the client capability probe fails and nothing renders.
- The client half is ready (auth-js 2.112.4 ships the passkey API behind
  `auth.experimental.passkey`); the server half needs an operator action
  (below). The design degrades silently until then, by construction.

## Server-side enablement path (operator/backend card — NOT in this change)

GoTrue ≥ 2.189.0 with:

- `GOTRUE_PASSKEY_ENABLED=true`
- `GOTRUE_WEBAUTHN_RP_ID=foodshare.club`
- `GOTRUE_WEBAUTHN_RP_DISPLAY_NAME=FoodShare`
- `GOTRUE_WEBAUTHN_RP_ORIGINS=https://foodshare.club` (HTTPS required except localhost)
- Migration `20260302000000_add_passkeys.up.sql` (webauthn_credentials +
  webauthn_challenges tables; ships with the GoTrue upgrade).

Server-side policy already matches the estate's stated passkey posture
(`t_a38b24df`): `ResidentKey: required`, `UserVerification: preferred`
(`internal/api/passkey_webauthn.go` in v2.189.0), discoverable login flow with
empty `allowCredentials` (no user binding), single-use short-lived challenges,
and a dedicated rate limiter on the passkey auth routes.

## Client design

- `src/lib/auth/passkey.ts` — capability detection + two-step ceremony driver:
  `auth.passkey.startAuthentication()` → `navigator.credentials.get()` with the
  caller-chosen mediation → `auth.passkey.verifyAuthentication()`. The
  one-shot `signInWithPasskey()` wrapper is NOT used: it does not expose
  `mediation`, and conditional UI needs `mediation: "conditional"`.
- `src/lib/supabase/client.ts` — `auth.experimental.passkey: true` (the
  auth-js gate for the whole passkey API).
- `LoginForm.tsx` — probe on mount (login mode, once); auto conditional prompt
  where `isConditionalMediationAvailable()`; button fallback otherwise. Dismissal
  and abort are silent; only a server-side failure from an explicit button press
  is surfaced, as the resolved code `errors.signInFailed` (existing key, all
  locales).
- One new i18n key (`AuthFlow.passkeyButton`), translated into all 21 locales
  in the same change (the `translations:check` budget ratchet forbids en-only
  keys); `check:locale-coverage` baseline re-stamped per its own prescribed
  fix (`--write-baseline` after coverage improves).

## Security review (this card, as implemented)

- **Phishing resistance**: RP ID and origin binding are server-side decisions
  (GoTrue WebAuthn config); the client never sets `rpId`. A credential minted
  for another origin cannot be replayed against this RP, and the assertion is
  origin-bound by the platform.
- **No username needed, no username leaked**: the discoverable flow sends no
  user hint; the OS prompt lists credentials for the RP, not accounts. The
  challenge row is created server-side without a user binding.
- **Challenge hygiene**: server-issued, single-use, short-lived
  (`ChallengeExpiryDuration`); the capability probe issues one challenge per
  login page load on WebAuthn-capable browsers that is never completed — it
  expires unused and grants nothing. Rate limiting is server-side
  (`limiterOpts.PasskeyAuthentication`, default 30).
- **User verification**: server policy `preferred` (GoTrue default, matches
  `t_a38b24df`). Passkey login therefore inherits the device's UV capability;
  on a device without biometrics/PIN the assertion proceeds without UV — the
  known trade-off of `preferred`, owned by the enrollment card, not this one.
- **Failure semantics**: a dismissed prompt is not an error and must never be
  shown as one (it would train readers to distrust the form); only explicit
  button-press server failures surface, via the existing error-code path.
- **No sensitive logging**: the driver logs booleans and codes only — never the
  credential, challenge, or user identity.
- **Bot surface**: the button is `type="button"` outside any submit path; the
  ceremony is initiated client-side only after a server-issued challenge, so no
  unauthenticated server state is reachable from the form.
- **Session minting**: identical to password sign-in — `verifyAuthentication`
  returns the session through the normal GoTrue token path; no new trust
  boundary, no service-role involvement, no client-side assertion of identity.

## Out of scope (sibling cards own these)

- Enrollment / registration of passkeys — `t_a38b24df` (residentKey required,
  UV preferred; GoTrue ≥ 2.189.0 prerequisite).
- Two-passkey enrollment prompt — `t_5173ffae`.
- Recovery when the only passkey is lost — `t_ab9f595a` (identity re-verification,
  not credential reset).
- Full accessibility pass (aria-live announcements, focus preservation) —
  `t_5b881294`. This change keeps the button natively keyboard-reachable and
  `aria-busy` while pending, nothing more.
- Rollout measurement — `t_e1bdab33`.
- The GoTrue upgrade + `GOTRUE_PASSKEY_*` env + migration itself — backend/ops
  work; this card's probe makes it self-activating the moment it lands.

## Gates run (2026-12-15)

- `bun test --ci --isolate src/__tests__/lib/auth/passkey-login.test.ts` — 16 pass / 0 fail.
- `bun test --ci --isolate` over auth + i18n suites — 262 pass / 0 fail.
- `bun run type-check` — exit 0. `bun run lint` — exit 0. `bun run format:changed` — exit 0.
- `bun run translations:check` — exit 0 (all locales within budget).
- `bun run check:catalogue`, `check:namespace-keys` — exit 0.
- `bun run check:locale-coverage` — exit 0 after the prescribed `--write-baseline` re-stamp.
- `check:i18n-text` (1639) and `check:i18n-attributes` (221) are RED on HEAD
  too (verified by stashing this change): pre-existing ratchet debt, unchanged
  by this card (identical counts before/after).
