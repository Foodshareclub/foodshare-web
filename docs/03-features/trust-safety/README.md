# Trust, Safety & Privacy Playbook

The estate's protection posture for the registration-wave era: rules that let anyone
who plays fair share listings, post blog articles, and volunteer — while user privacy
and safety are enforced in code, not just promised in text.

Companion policy documents (the public-facing rule set, ready to serve):

- [Community Guidelines](./COMMUNITY_GUIDELINES.md) — the rules, written for users
- [Privacy](./PRIVACY.md) — what we collect, why, and for how long (draft — legal review pending)
- [Reporting & Appeals](./REPORTING_AND_APPEALS.md) — how harm gets fixed, and how decisions get challenged

---

## 1. Design principles

Grounded in current practice — the DTSP Safe Framework (now ISO/IEC 25389:2025, 35
practices across five commitments), the OWASP Bot Management cheat sheet (account
creation risk OAT-019), and GDPR Article 25 (privacy by design and by default):

1. **Open by default, guarded at the edges.** Anyone may list, post, and volunteer.
   Friction is earned by behavior, never imposed on identity (stakes-gated verification,
   not signup-gated).
2. **Graduated response.** Cheap invisible checks first (verification, velocity);
   friction (challenge, review queue) only when signals say so; blocks reserved for
   confirmed abuse — always with an appeal path.
3. **Remedy is a product surface.** Every enforcement action (takedown, suspension)
   has a visible appeal route. A rule without a remedy is a liability, not a shield.
4. **Minimize, then protect.** Collect only what each feature needs; approximate
   locations by default; short retention on logs; need-to-know access via RLS.
5. **Publish and report.** Policies are public; enforcement is logged; periodic
   transparency summaries build the trust the platform runs on.

## 2. What the estate already enforces (verified inventory)

| Surface              | Mechanism                                                                 | Where                                                           |
| -------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Row-level privacy    | RLS policies across all tables (491 policy matches in 24 migration files) | `foodshare-backend/supabase/migrations/`                        |
| User blocking        | `blocked_users` table                                                     | `supabase/functions/_shared/database.types.ts`                  |
| Content reporting    | `post_reports` table (FK-cascaded)                                        | migrations + edge functions                                     |
| Forum moderation     | `forum_moderation_queue` / `_notes` / `_stats` / `forum_moderator_logs`   | migrations                                                      |
| Rate limiting        | `check_rate_limit` RPC (Redis/Upstash), **fails closed**                  | `api-v1-cache/lib/redis.ts`, `api-v1-auth`, `ai-enrich-listing` |
| Signup velocity      | `enforce_signup_velocity` trigger on `auth.users`: 3/hr per IP + device via `check_rate_limit`, **fails closed**; Kong stamps `gateway_ip` | `supabase/migrations/20261214130000_signup_velocity_limits.sql`, `volumes/api/kong.yml` |
| Auth throttle        | verification-resend 3/hr per email (in-memory)                            | `api-v1-auth/lib/verify.ts`                                     |
| Admin access         | defense-in-depth: `proxy.ts` + admin layout + service-role-only check     | `src/proxy.ts`, `src/lib/data/admin-check.ts`                   |
| Location privacy     | `post_stripped_address` + `location_type` (approximate by design)         | `posts` schema                                                  |
| Moderation fields    | `moderator_id`, `moderator_notes` on posts                                | `posts` schema                                                  |
| Listing quality gate | cover invariant: a1 own-domain → a2 generated (tier-gated)                | `listing_enrich_queue` + `ai-enrich-listing`                    |

## 3. Verified gaps (reviewed 2026-12-13, against §1 sources)

| #   | Gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Risk under a registration wave                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| G1  | **Policy set incomplete** — `/privacy` + `/terms` pages exist and are i18n'd, but the served privacy text is stale (claims password collection — this platform has none — "Last updated: December 2024"); community/reporting pages were absent (added by this change); OAuth privacy-policy checkbox unchecked                                                                                                                                                                                                                                                                                       | `src/app/privacy/page.tsx`, `src/app/terms/page.tsx`; `OAUTH_SETUP_GUIDE.md` L230 ⬜                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Users can't know the current rules; a policy that misstates what we collect is worse than none            |
| G2  | **~~No signup velocity / disposable-domain checks~~ — closed 2026-12-14; honeypot render-time check open**                                                                                                                                                                                                                                                    | CLOSED for velocity + disposable (2026-12-14): `enforce_signup_velocity` BEFORE INSERT trigger on `auth.users` — 3/hr per IP + device through `check_rate_limit`, fail-closed, Kong gateway stamps an unrotatable `gateway_ip`, Apple path carries the identity and maps the rejection to 429; disposable-domain denylist at the edge + the same boundary. The per-email dimension is subsumed at creation (email uniqueness). Honeypot: hidden fields on both web signup forms + server-side rejection in `signUp` (`src/lib/auth/signup-honeypot.ts`); render-time check still open | Bot mass-registration pollutes listings, chat, reviews                                         |
| G3  | **No appeals path** for takedowns/suspensions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Closed 2026-12-14 (t_197f3fa8): `appeals` table + public `api-v1-appeals` + `/appeal` form — closed-account users can appeal (required contact email); admin-only table access, service-role insert is the only write path; IP rate limit + honeypot on the public endpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Remedy path live; admin decision queue (under_review/upheld/rejected + notification-with-link) still open |
| G4  | **No trust-gating of new accounts** (limits until trust is earned) — **posting closed 2026-12-14** (t_a5866058): `20261214020000_trust_gate_new_accounts.sql` gates every post_type at 24h account age on both server choke points (`create_listing_transactional` RPC returns `TRUST_GATE_NEW_ACCOUNT`; RESTRICTIVE RLS policy on posts INSERT), boundary-verified on PG17; volunteer is a post_type, so covered; blog has no enforcement surface (feature not in the estate — gate it when it lands); quotas/velocity variant (posts/day, DM recipients/day) and forum/messaging gating remain open | was: 0 matches for account-age/posting-limit logic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Posting spam-waves now friction-gated at 24h; messaging/forum/listing quotas still open                   |
| G5  | **Moderation queue is not risk-scored; auto-hide threshold landed 2026-12-14**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **Auto-hide closed (t_d593863a):** `20261214140000_auto_hide_reported_listings.sql` — AFTER INSERT trigger on `post_reports` (the single write path: web server actions insert directly under RLS; no report RPC exists) hides an active listing at 3+ DISTINCT open reports from trusted accounts (`is_account_old_enough` ≥24h — the same single-source helper as the posting trust gate); idempotent transition-guarded, one `hidden` activity log without reporter identities, dismissed/resolved never count, admins restore via the existing reactivate path; boundary-verified on PG17 (8 tests: threshold, distinctness, trust boundary, dismissed exclusion, idempotence, SECURITY DEFINER). Risk-scored ordering + classifier-flag hides remain open (t_6f3c402b design lane); report-insert rate limiting open (`check_rate_limit` not wired to the report path) | Reviewer time still burns on low-risk items until ordering lands; single-report weaponization closed      |
| G6  | **No retention schedule / transparency reporting** — **orphan-purge landed 2026-12-14** (t_b7eb146e): migration `20261214030000_purge_orphaned_activity_logs.sql` stamps activity rows orphaned by post deletion (BEFORE DELETE trigger on posts + one-time conservative backfill that spares the InvitationService analytics marker), daily pg_cron purge after a 7-day grace (moderation/appeals reference window); scenario-verified on PG17. Remaining: age-based purge (playbook suggests 90d) for logs/analytics/terminal queue rows, and the transparency report                               | was: no purge jobs for logs/queue rows found; no reporting doc                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Storage creep bounded for orphaned activity; age-based backlog + accountability record still open         |
| G7  | **Account erasure (Art. 17) was incomplete — cascade half landed 2026-12-14** (t_6cddad2a): `deleteAccount` removed storage folders then `deleteUser`, but the DB half rode on FK behavior — the PG15→17 restore migration re-added user-content FKs WITHOUT ON DELETE (NO ACTION → deletion of any user owning a post/comment/forum row/report/room/address **fails with an FK violation**, reproduced on scratch PG17), and `post_activity_logs.actor_id`/`forum_messages.sender_id` were SET NULL (anonymize ≠ erase). `20261214040000_account_erasure_cascade.sql` normalizes 12 user-identity FKs to CASCADE + guarantees the chain anchor (`profiles.id → auth.users` CASCADE, missing since the PG migration); rule: user-owned rows CASCADE, others'-owned refs stay SET NULL, security/audit trails stay SET NULL by design. Contract test `supabase/tests/account_erasure_contract.sql` (anchor assertion + full-chain erase + no-over-deletion + anonymization) verified on PG17. Remaining open: staff/admin reference FKs still NO ACTION (admin self-deletion blocked), bilateral-room void trade-off (room + counterpart chat vanish when one party erases — NOT NULL columns force it), SET NULL/SET NULL race when one log row's actor AND post both dangle, storage sweep is handler-side (not SQL-testable) | was: erasure assumed working from the handler; FK audit showed NO ACTION/SET NULL classes | User erasure now completes end-to-end; admin-path + room-void remain as recorded                     |

## 4. Target control set (prioritized)

**P0 — before the wave peaks (policy + signup hygiene):**

- Serve the policy documents (§ companion files) as public pages (`/guidelines`,
  `/privacy`, `/report`); link them in signup, OAuth consent, and listing/post forms
  (in-flow policy guidance — the Upwork pattern). Privacy policy needs legal review
  before publication.
- Signup hardening per OWASP OAT-019: verify email **before** the account is usable
  (gate posting/messaging behind verification); disposable-domain denylist (refresh
  weekly); per-IP + per-email signup velocity via the existing `check_rate_limit`
  RPC (suggest 3 accounts/hr/IP as a starting ceiling); honeypot + render-time check
  on the signup form.

**P1 — within the wave (behavioral protection):**

- Trust-gating: new accounts (age < 24h or < N verified posts) get reduced quotas
  (posts/day, DM recipients/day) lifted by behavior — not by payment.
  (Posting half landed 2026-12-14, t_a5866058: hard 24h age gate on all
  post_types at the RPC + RESTRICTIVE RLS — see G4; quota/velocity variant
  still open.)
- Appeals: `appeals` table + admin queue; every enforcement action writes a
  notification with the appeal link (REPORTING_AND_APPEALS.md defines the flow).
  (Filing path landed 2026-12-14, t_197f3fa8: `appeals` table + public
  `api-v1-appeals` endpoint + `/appeal` form — see G3; admin decision queue and
  enforcement-notification links still open.)
- Risk-scored moderation queue: order `forum_moderation_queue` and listing reports by
  (report count, reporter trust, content classifier score); auto-hide only at 3+
  distinct reports or a high-confidence classifier flag (never a single report).
  (Auto-hide half landed 2026-12-14, t_d593863a: 3+ distinct open reports from
  ≥24h accounts hide the listing pending review — trigger on `post_reports`,
  admin-restorable, transition-logged; risk-scored ordering and the
  classifier-flag path remain open.)

**P2 — after the wave (accountability):**

- Retention schedule: auto-purge `post_activity_logs`, analytics, and queue terminal
  rows on a schedule (suggest 90 days); register it in this playbook.
- Quarterly transparency summary (reports received/acted-on, accounts removed) —
  the DTSP Commitment 5 practice, at startup scale.

## 5. Review rule

This playbook is a living document: every wave that touches auth, posting, messaging,
or moderation re-reads §3–§4 and either closes a gap or records why it stays open.
Gaps are closed by code + policy together — a rule without enforcement is decoration,
and enforcement without a published rule is arbitrary.
