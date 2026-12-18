# Moderator Training

How FoodShare moderators decide, log, and escalate. This module is the
onboarding text for every human who touches the moderation queue; the
companion [Calibration protocol](./CALIBRATION.md) defines how decisions are
measured against each other.

Every rule below is grounded in the [Community Guidelines](./COMMUNITY_GUIDELINES.md)
(the public rule set) or the [Trust & Safety Playbook](./README.md) (the
enforcement posture). Where the code is the source of truth for a vocabulary,
the code path is cited. Nothing in this module invents policy — if a situation
is not covered here or in the Guidelines, escalate (§14) rather than improvise.

---

## 1. Mission and scope

FoodShare exists to move surplus food to the people who need it, as a
neighborhood that looks out for itself (Community Guidelines, preamble).
Moderators protect that neighborhood. The Guidelines apply to listings, blog
articles, volunteer work, chat, and reviews on **every platform: web, iOS,
Android, and the Telegram bot** — a decision made on one surface binds the
same content everywhere it appears.

Your job is not to enforce your taste. It is to apply the published rules the
same way for everyone, founders included (Guidelines §6), and to leave a
record that lets the member understand, appeal, and — when you were wrong —
be made whole.

## 2. The proportionality ladder

Guidelines §5 ("What happens when rules break") fixes the order of force:

1. **Education first** for honest mistakes — a warning that explains the rule.
2. **Content removal** — the post, listing, or message comes down.
3. **Temporary suspension** — the member loses the ability to post.
4. **Permanent removal** — reserved for abuse or safety violations.

Climb the ladder only as far as the violation requires, and never skip the
rung that fits an honest mistake. A first-time cluttered listing is a warning,
not a ban; a threat or a minors-safety violation is not a warning.

## 3. Decision vocabulary: the five resolution actions

The resolution vocabulary is frozen in code — `resolveReportSchema` in
`src/app/actions/reports.ts`:

| Action         | When it applies                                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dismissed`    | No violation on the merits, or the report is outside the Guidelines (e.g. taste, not rules). Record the reason — a dismissal is a decision too (Guidelines §5; Playbook: "no action (with a reason recorded)").                 |
| `warning_sent` | Education rung: first offense, honest mistake, correctable behavior. The member learns the rule (Guidelines §5 ladder rung 1).                                                                                                  |
| `post_hidden`  | Reversible takedown: content stays recoverable while the member is notified and can fix or appeal. Fits stale/misleading listings, unresolved safety disclosures, and confirming an AI hide (Guidelines §1; Playbook HITL row). |
| `post_removed` | Final content removal: confirmed abuse, unsafe food, privacy violations, spam past the report threshold (Guidelines §5 rung 2; §1 safety-relevant honesty).                                                                     |
| `user_banned`  | Account-level action for abuse or safety violations — threats, hate, exploitation, minors-safety escalation outcomes. Never a first rung for honest mistakes (Guidelines §5 rungs 3–4).                                         |

`post_hidden` vs `post_removed`: hide is reversible and buys the member a
correction path; remove is final. When in doubt on a first offense, hide and
educate.

## 4. Intake taxonomy: the eight report reasons and triage

The intake vocabulary is frozen in code — `reportReasons` in
`src/app/actions/reports.ts`:

| Reason           | Triage notes                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spam`           | Check the report threshold (§5 below) and whether automation is involved (Guidelines §4: no mass messaging, no automation posting on your behalf).        |
| `inappropriate`  | Could be content OR conduct — judge the content against §4 (harassment, hate, private info) and act on the violation, not the reporter's label.           |
| `misleading`     | §1: post what you actually have; honest availability; no sale of food. Distinguish deception from staleness (§6 boundary items in the calibration set).   |
| `expired`        | §1 honest availability + safety-relevant honesty: stale-but-harmless ≠ past the safe window. The latter is a removal, not a warning.                      |
| `wrong_location` | Usually correctable: educate first; escalate when the wrong location causes real harm or hides a private address (§3: meet in public places).             |
| `safety_concern` | Never the slowest lane. Allergen honesty (§1), threats (§4), minors (§4) — see §8 and §9 below.                                                           |
| `duplicate`      | §1 "One listing, one offer" targets visibility farming of the _same_ offer; a recurring distinct post (weekly shifts, dated events) is not a duplicate.   |
| `other`          | Read the description for the real violation; if there is none, dismiss with a reason — the report channel is not a takedown request (§5 proportionality). |

## 5. The single-report rule

**A single report never removes content.** Removal requires repeated reports
from distinct members (the auto-hide trigger is 3+ distinct open reports from
accounts old enough to be trusted) or a high-confidence automated flag that a
human then reviews (Guidelines §5; Playbook HITL row and G5). This protects
reporting from being weaponized against competitors and critics
([Reporting & Appeals](./REPORTING_AND_APPEALS.md)). One report on content you
believe violates the rules: act on the education rung, or gather evidence of
the violation itself — do not remove on one voice alone.

## 6. The HITL boundary: what AI may do, what needs a human

Human-in-the-loop enforcement is a hard boundary (Playbook HITL row,
t_999fa751/D2; `ai_moderation_tier()` in the backend tiering migration):

- The AI auto-action whitelist is **`hide_post` ONLY**. `ban_user`,
  `remove_post`, and `warn_user` never fire without a human at any confidence.
- Auto-hide fires only at ≥0.95 confidence under a 24h cap that fails closed
  to the human queue; ≥0.70 routes to the fast human queue; everything else
  escalates with context.
- Every automated restriction is reversible, logged, and stays in the human
  queue for confirmation. A hidden listing is a _proposal_, not a verdict —
  you confirm it (`post_hidden` upheld) or reverse it (`dismissed`, content
  restored). Hidden content is always human-reviewable and always appealable
  (Guidelines §5).

You are the human in the loop. Never treat an AI flag as the decision; treat
it as a prioritization signal.

## 7. Reporter safety and anti-retaliation

- **Reporter identity is hidden from the reported party.** The RLS policy on
  `post_reports` is reporter-or-admin ("Users can view own reports or admins
  all", baseline migration); the same shape guards `forum_reports`. Never
  reveal, hint at, or confirm who reported.
- **Retaliation counter-reports are review hints, never enforcement.** When a
  reported member counter-reports the reporter within the signal window, the
  pair is recorded admin-only in `retaliation_signals` (reporter-safety lane,
  migration `20261218030000_reporter_retaliation_signals.sql`) and paged to
  the admin channel. The hint tells you to watch the pair; it does not change
  the merits. Judge the original report on its own evidence (§4 of the
  Guidelines still applies to whoever filed it).
- Telegram report alerts go to the admin channel only — reporter identity
  never travels through bot surfaces.

## 8. Minors and vulnerable members

Minors receive the same protection as adults: **no adult contacts minors
through the platform outside arranged, supervised community activities**
(Guidelines §4). A safety concern involving a minor escalates immediately —
to the safety lead/admin — as a holding measure while the escalation runs;
the final action comes from the escalated review, never as a lone moderator
decision. A dedicated fast-lane route for minors cases is planned
(card t_16f35122, open) — until it ships, escalation is manual and immediate.
The same urgency applies to any report suggesting a vulnerable member is at
risk: jump the queue ([Reporting & Appeals](./REPORTING_AND_APPEALS.md),
urgent safety matters).

## 9. Appeals and DSA routes

Every enforcement decision — content removal, suspension, account closure —
is appealable (Guidelines §5; Reporting & Appeals):

- The member is notified with the decision, the rule cited, and the evidence
  category considered (not the raw evidence).
- Appeals land in the `appeals` table via the public `/appeal` form
  (migration `20261214150000_create_appeals.sql`); a moderator who did not
  make the original decision reviews, with a written reason either way,
  target 7 days.
- Every decided appeal carries the external settlement route: how to refer
  the dispute to a certified out-of-court dispute settlement body (DSA
  Art. 20(5)/21(1), with the Commission's list of certified bodies) and a
  reminder that court proceedings remain available (migration
  `20261215140000_appeals_settlement_route.sql`).
- A successful appeal restores the content or account and records the
  correction — decisions are auditable in both directions. Your own decisions
  are appealable too; moderator actions go to the same review path.

## 10. Logging discipline

- **`moderation_actions`** (migration `20261215110000_moderation_actions.sql`)
  is the enforcement ledger: action type (`listing_hidden`, `listing_removed`,
  `listing_reactivated`, `warning_sent`, `user_banned`), the report it came
  from, the rule cited, the evidence category, and a **non-empty
  statement-of-reasons** (DSA Art. 17). If you cannot write the statement in
  one sentence, you do not have a decision yet (Reporting & Appeals:
  "decisions you can't explain in one sentence don't ship").
- **`forum_moderator_logs`** (baseline migration) records every forum
  moderation action: moderator, action type, target, reason, details JSON.
- Report resolutions write `moderator_id`, `moderator_action`,
  `moderator_notes`, and `resolved_at` on the report row itself
  (`resolvePostReport`, `src/app/actions/reports.ts`).
- Every enforcement decision is logged and appealable (Guidelines §5) — the
  log is the appeal's source of truth. Write it as if the member will read
  it, because they will (through the notice and appeal bundle).

## 11. Privacy in owner notices

Owner-facing notices (the `get_listing_moderation_notices` RPC and the notice
panels on `/my-posts` / `/user-listings`) are owner-scoped, fail-closed, and
carry **no reporter identity** — the statement bundle, the AI-assisted flag
per AI-Act Art. 50 where an AI action occurred, and a pre-filled `/appeal`
link. Never paste reporter identities, report counts tied to named members,
or raw report text into a notice, a chat message to the owner, or a log line
that the owner can see. Location data is approximate by design (Playbook
inventory: `post_stripped_address` + `location_type`); do not sharpen it in
any notice.

## 12. Forum trust ladder context

Forum participation is graduated by `forum_trust_levels` (levels 0–4:
New User, Basic, Member, Regular, Leader — the ladder definitions live in the
baseline migration; level names in the backend contract fixture
`supabase/tests/chat_contact_trust_gate_contract.sql`). Level 2 ("Member") is
the first rung that can send messages; the chat contact-information gate
requires **both** participants at ≥2 before contact details may be exchanged
(migration `20261215210000_chat_contact_trust_gate.sql`). When judging forum
and chat conduct, the member's rung is context, not an excuse: a low rung
explains friction limits, not immunity from §4. Silenced users demote to 0,
so a conduct record tightens the gates automatically.

## 13. Escalation and handoff

Escalate upward — do not improvise precedent (Reporting & Appeals, "For
moderators"):

- **Novel harm types** the Guidelines do not clearly cover.
- **Legal questions** (law-enforcement requests, authority orders, defamation
  claims) — route through the DSA point of contact
  ([DSA_POINT_OF_CONTACT.md](./DSA_POINT_OF_CONTACT.md)).
- **Founder conduct** — the same rules apply to everyone (§6), so founder
  cases escalate rather than get special handling in either direction.
- **Minors / vulnerable-member safety** — immediately, per §8.
- **Urgent safety** (imminent danger, CSAM, doxxing) — jump the queue; where
  local law requires, we report to the appropriate authorities (Reporting &
  Appeals).

Handoff means: the queue item, your evidence category, your one-sentence
statement, and why it exceeds your lane. The next moderator picks up a
decision, not a mystery.

## 14. The calibration ritual

Moderation is a judgment craft, and judgment drifts. Every moderator labels
the sealed calibration set on the [CALIBRATION.md](./CALIBRATION.md) cadence
and is measured against peers and gold by Cohen's κ
(`scripts/score-moderator-calibration.ts`). A round below the pass bar
triggers targeted retraining on the disagreeing items — the set is the shared
definition of "what the rules mean in practice", and staying calibrated is
how "the same way for everyone" (§6) stays true in practice.
