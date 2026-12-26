# On-Call Rotation & Escalation Policy

> Estate-level ops policy for FoodShare (foodshare.club). Written 2026-12-19
> from card `t_33aeb038` (foodshare board). Reviewed monthly — §5.
> Where a runbook disagrees with this policy on failure handling, the runbook
> wins for that failure class; file a card to reconcile.

## 1. The reality this policy is written against

FoodShare is a volunteer nonprofit run by **one human operator** plus an
autonomous agent fleet (profiles `lead`, `default`, `verifier`, `reviewer`,
`cybersecurity`) that works the `foodshare` kanban board. There is no second
human in the rotation, and this policy does not pretend otherwise.

The rotation is therefore **lane-based, not person-based**:

| Lane | Who/what | Coverage | Job |
|---|---|---|---|
| Detection | Automated monitors (watchdog Worker, UptimeRobot, Healthchecks, in-estate monitor) | 24/7, ~5 min cadence | Notice failure, alert the operator's phone/email |
| Triage | Agent fleet via `foodshare` board cards | Dispatcher-claimed, continuous | Classify severity, investigate, prepare the fix |
| Response | The operator (sole human) | Paged on P0; asynchronous otherwise | Decide, authorize production actions, execute operator-gated steps |

**Backup seat: VACANT.** There is no named second human. The backup *function*
is fulfilled by lane independence, which is why the monitoring design is a hard
requirement rather than a nicety:

- A total Cloudflare-plane outage (watchdog's own network) still alerts via
  UptimeRobot's independent e-mail lane and the Healthchecks dead-man's-switch.
- A dead Telegram bot still leaves both e-mail lanes.
- A dead Mac Studio still leaves the CF-hosted watchdog and UptimeRobot.
- The in-estate monitor (`foodshare-backend/scripts/external-monitor.sh`) runs
  on the web host and cannot report an estate-wide failure — that gap is
  exactly what the independent lanes exist to cover
  (WATCHDOG_SPEC §1).

Filling the human backup seat (a named volunteer with phone + board access) is
a standing item the monthly review tracks (§5). Until it is filled, any
plan that assumes a second human is invalid.

## 2. Escalation tiers

Severity is assigned by the triaging agent (or the operator) at intake; the
tier decides the channel and the clock, not the effort.

### P0 — production down, data at risk, or active harm

Apex/API unreachable, tunnel down, data loss or corruption, an active security
breach, or a child-safety / food-safety incident with harm potential. The
shipped iOS app hardcodes `https://api.foodshare.club`, so any tunnel outage
takes down the production app, not just the website — treat as P0.

- **Page:** the watchdog's Telegram alert reaches the operator's phone within
  minutes (WATCHDOG_SPEC §5.3). A human-caused P0 that no monitor caught is
  paged by the operator's own discovery — the monitors are detection, not the
  only path to a page.
- **Clock:** immediate. Operator acknowledges; agent fleet opens a P0 board
  card and works the matching runbook while the operator decides.
- **Runbooks:** `CLOUDFLARE-TUNNEL-OUTAGE-RUNBOOK.md` (apex 530/1033, TLS
  faults), `WATCHDOG_RUNBOOK_2026-11-16.md` (monitoring lane failures),
  security CRITICAL findings follow `cybersecurity → lead → operator` with
  affected work paused (AI_SAFETY_INCIDENT_RUNBOOK escalation line,
  `Foodshareclub/foodshare-backend → docs/`).

### P1 — degraded but serving

One edge function down, Upstash-style quota exhaustion, a moderation backlog
growing, a blocked deploy lane, a red CI gate on a shipped surface.

- **Page:** none directly. Board card (priority raised) + GitHub issue.
- **Clock:** agent lanes triage same day; if unresolved after 24 h the lead
  pages the operator via the board + Telegram admin chat.
- **Precedent:** the Upstash Free-quota incident (t_c304087e) — quota alerts
  are designed to re-alert once per 24 h, not per probe, so a P1 does not
  train the operator to ignore the channel.

### P2 — non-urgent

Bugs without user impact, content, polish, backlog items.

- **Page:** none. Board card / GitHub issue, worked in normal cadence.

### External reports

| Source | Channel | First responder |
|---|---|---|
| Users / pantry community | `support@foodshare.club` (public; `foodshare-app/README.md`) and the in-app report surfaces | Agent fleet triages; operator for anything safety-adjacent |
| Security researchers | Private reporting path per `SECURITY.md` (repo root) and `docs/03-features/security/` | `cybersecurity` profile; CRITICAL → lead → operator |
| AI/content incidents | AI_SAFETY_INCIDENT_RUNBOOK triage (`Foodshareclub/foodshare-backend → docs/`) | Agent fleet per the runbook; operator for anything with harm potential |

## 3. Paging via existing channels

No new paging infrastructure (no PagerDuty-class service). The estate's
$0/month monitoring constraint (WATCHDOG_SPEC cost line) holds: every channel
below already exists and is named here so a responder never has to guess.

| Channel | Reaches | Carries | Evidence |
|---|---|---|---|
| Telegram watchdog bot → thread `foodshare-watchdog` | Operator's **phone** | P0/P1 alerts, ~5-min detection cadence; `POST /test` proves the path | WATCHDOG_SPEC §5.3; `Foodshareclub/foodshare-backend → docs/WATCHDOG_SPEC_2026-11-16.md` |
| Telegram admin chat (`ADMIN_CHAT_ID`) | Operator's phone | Monitor + product notifications, same values the product uses | `scripts/notify-telegram.sh` (token/chat id from env — names only, never values) |
| UptimeRobot (lane 2, independent vendor) | Operator's **e-mail** | Apex + API-plane HTTP monitors; survives a total CF outage | WATCHDOG_SPEC §5.4 |
| Healthchecks.io dead-man's-switch | Operator's e-mail | Fires when the watchdog itself is silent (3× missed pings, 15 min grace) | WATCHDOG_SPEC §6 |
| In-estate monitor | Telegram admin chat | Web-host-local checks; cannot see estate-wide failure by design | `scripts/external-monitor.sh` (vendored in web, canonical in backend) |
| SLO alert router / SQL access probe | systemd timers on the serving host | Scheduled probes, alert on breach | `Foodshareclub/foodshare-backend → scripts/monitoring/` |
| `foodshare` kanban board | Agent fleet queue | Cards = work + record; dispatcher claims; priorities route | Board conventions (team-protocol) |
| GitHub issues / PRs (Foodshareclub org) | Repo lanes + CI signal | Per-repo tracking; CI conclusions are a detection surface | Estate repos |
| `support@foodshare.club` | Public users | Inbound user reports | `foodshare-app/README.md` |

Credential discipline on this table: channels are referenced by **name only**
(`TELEGRAM_BOT_TOKEN`, `ADMIN_CHAT_ID`, `WATCHDOG_TELEGRAM_BOT_TOKEN`,
`WATCHDOG_TELEGRAM_CHAT_ID`) — never values, never chat ids, never phone
numbers. The watchdog's frozen naming (spec §9) means automation keys off
these names; renaming breaks the lanes.

## 4. Acknowledgement and handoff

- An alert without an ack is an open loop: the operator acks on the board card
  (or the watchdog's `known_down` flag records an expected-red condition, so a
  known outage does not re-page every 6 h — WATCHDOG_SPEC §5.3).
- Agent-fleet work is handed off on the card, never in chat: the card carries
  the commit, changed paths, checks with exit status, and the next action.
- Operator-gated actions (VPS recovery, Supabase dashboard, CF mutations,
  credential rotation) are recorded on the card as the gate, with the exact
  step, so the operator lane can execute without re-derivation.

## 5. Monthly review (cadence, owner, checklist)

**When:** 1st of each month, 09:00Z — folded into the existing monthly proof
ritual (WATCHDOG_SPEC §6), one ~5-minute pass covering both watchdog proof and
this policy. **Owner:** operator performs the proof; `lead` files or refreshes
the review card on the `foodshare` board.

Checklist (evidence lands as one board comment, `sync:github` tag):

1. Telegram path alive: `POST /test` → test message received on the phone.
2. UptimeRobot monitors up (`getMonitors`: 2 = up).
3. Healthchecks last ping fresh (grace not breached).
4. In-estate monitor's last run green; SLO router timers enabled.
5. Board lanes healthy: no stuck claims, no untriaged P0/P1 older than a week.
6. This doc's contacts/channels still accurate; file cards for any gap.
7. Backup-seat status: still vacant, or a named volunteer now exists (then
   rewrite §1 and the rotation table in the same PR).

First scheduled review: card filed 2026-12-19 for the 2027-01-01 pass. Each
review either closes cleanly or spawns the next month's card with gaps named —
a review that produces no card and no comment did not happen.

## 6. What this policy deliberately does not do

- **No compensation or hours policy.** Volunteers; the estate does not buy
  on-call coverage it does not have.
- **No second-human claim.** The backup seat is documented as vacant until a
  human exists; monitoring independence is the mitigation, stated plainly.
- **No auto-remediation beyond fail-closed monitors.** Destructive actions
  never auto-fire (AI moderation tiering discipline); production mutations
  stay operator-gated.
- **No new paid paging.** If the estate ever outgrows $0/month monitoring,
  that is a lead → operator decision with a cost figure, not a quiet upgrade.

## Related

- `WATCHDOG_RUNBOOK_2026-11-16.md` — operator procedures for the monitoring lanes
- `CLOUDFLARE-TUNNEL-OUTAGE-RUNBOOK.md` — P0 runbook for the most likely P0
- `CLOUDFLARE-TUNNEL-FAILOVER-RUNBOOK.md` — tunnel failover
- `CANARY_DEPLOYMENT_RUNBOOK.md` — deploy verification
- `Foodshareclub/foodshare-backend → docs/WATCHDOG_SPEC_2026-11-16.md` — authoritative monitoring spec
- `Foodshareclub/foodshare-backend → docs/AI_SAFETY_INCIDENT_RUNBOOK_2026-12-18.md` — AI/content incident triage
- `docs/03-features/security/README.md` + `SECURITY.md` — private vulnerability reporting