# FoodShare Privacy

_Draft for legal review — do not serve publicly until reviewed. Implementation status
of each commitment is tracked in the [Trust & Safety Playbook](./README.md)._

FoodShare handles personal data about food security, location, and community
participation. That deserves care. This policy states what we collect, why we collect
it, how long we keep it, and what rights you have — written to be read, not skimmed
past.

## 1. What we collect

**Account** — when you sign in with email and password, or with a connected provider
(Google, Apple, or Facebook): your email or provider identifier, display name/nickname,
and the password you set at signup. We do collect passwords; they are protected by our
authentication provider and are not stored in plaintext.

**Listings you post** — title, description, category, images you upload, and the
pickup location you choose. Locations are stored as coordinates and an approximate
area label; exact street addresses are stripped from public surfaces (`post_stripped_address`).

**Activity** — views, arranged-pickup states, chat messages, reviews, reports you file
or receive, and volunteer sign-ups. This is what makes the platform work (matching,
safety review, dispute resolution).

**Technical** — standard server logs (IP, user agent, timestamps) used for abuse
prevention and rate limiting. Analytics are aggregate.

## 2. Why we collect it (purpose limitation)

Every field above maps to a feature you use: listings exist to be found and picked up;
chat exists to arrange pickups; reports exist to keep the community safe; logs exist to
stop bots and abuse. We do not build advertising profiles, we do not sell data, and we
do not use your content to train third-party models.

## 3. Privacy by default

- Your profile shows what you choose to share — name and what you're giving/asking,
  not your address or phone number.
- Location is approximate on public surfaces; exact pickup details are shared only
  through arranged flows.
- New accounts start with the most private settings; nothing is public "just in case."
- Blocking someone cuts contact channels both ways.

## 4. How long we keep it

- Active account data: while your account is active.
- Deleted listings: removed from public surfaces immediately; purged from storage on
  a defined schedule (see the Playbook's retention section).
- Server logs: short retention (target 90 days), then automatic purge.
- Chat: retained while your account is active; deleted on account deletion.
- Signup fingerprint references (md5 digests only, never raw device/IP values)
  and banned-evasion review flags: 365 days, then automatic purge; erased with
  your account on deletion.
- Backups: rotated on a short cycle so deletion propagates.

We minimize what we store, and we purge what we no longer need — on a schedule we
publish, not on a whim.

## 5. Who can see it

Row-level security enforces access at the database layer: your private fields are
visible only to you; listing content is public by design (that's the point); contact
details are never public. Moderators see only what enforcement requires, and moderator
actions are logged. Our hosting (Supabase API, edge functions, CDN) processes data
under contract and within our infrastructure controls.

## 6. Your rights

You may access, correct, export, or delete your data, and you may withdraw consent for
optional processing (e.g., bot connection) at any time. Use the in-app settings, or
contact us — we respond to data requests promptly and explain any refusal in writing.
If you believe we've mishandled your data, you also have the right to complain to your
local data-protection authority.

## 7. Changes

Material changes to this policy are announced in-app before they take effect, with the
previous version kept available. The "last updated" date below always reflects the
current text.

_Last updated: 2026-12-14 (draft — pending legal review; §1 corrected against the live auth stack — see card t_cd3848cb)._
