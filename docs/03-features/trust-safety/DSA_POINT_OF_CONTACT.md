# DSA point of contact — page, scope analysis, and coordinator registration

Status: point-of-contact page delivered (`/contact`, this wave, card t_ee39c631).
Coordinator registration: **operator decision required** — see §4. This document
is an engineering record, not legal advice; the PRIVACY.md draft carries the
same caveat pending legal review.

## 1. What shipped

- `src/app/contact/page.tsx` — the single public point of contact, localized in
  all 21 locales (`Contact` namespace). One electronic channel
  (`contact@foodshare.club`), the users' structured paths (`/report`,
  `/appeal`, `/feedback`), an authorities paragraph, and the legal name.
  Static by design: no form, no PII intake, no new write surface.
- Footer link (`src/components/footer/Footer.tsx`) — `Contact` beside the
  existing Privacy/Terms/Community/Reporting/Appeals links.
- Legal name in the page component, not the catalog — the same treatment the
  footer gives "Foodshare Club, Limited." and the Donation namespace gives
  "FoodShare Club Ltd, UK 14023669" (kept verbatim in all 21 locales there).

## 2. Territorial scope — what the evidence says

The card premise is "register with the Digital Services Coordinator". Before
building, the estate's actual legal posture was verified against the regulation
text (EUR-Lex, Regulation (EU) 2022/2065) and the repo:

| Fact                                                    | Source                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| Entity: Foodshare Club Limited, **UK** company 14023669 | `messages/en.json` Donation.trust_registered; App Store developer record |
| No EU establishment found in any estate repo            | grep sweep (no EU entity, address, or branch)                            |
| Apps distributed globally (both stores)                 | App Store / Google Play listings                                         |
| Map is global-neutral (no regional hardcoding)          | `src/hooks/useDefaultMapCenter.ts`                                       |

Regulation articles (verified against the official text, not summaries):

- **Art 2(1)** — the DSA applies to intermediary services offered to recipients
  located in the Union, _irrespective of where the provider is established_.
  A UK company whose apps are globally available is in scope in principle if EU
  recipients use the service.
- **Art 11** — single point of contact for Member States' authorities, the
  Commission and the Board: designated, published, kept up to date, languages
  specified.
- **Art 12** — single point of contact for recipients of the service: direct,
  rapid, electronic, user-friendly; published and kept up to date.
- **Art 13** — a provider _without an EU establishment_ that offers services in
  the Union **shall designate a legal representative in writing** in one of the
  Member States where it offers services.
- **Art 56(6)** — for a provider without an EU establishment, the Member State
  where its legal representative resides or is established (or the Commission)
  has powers to supervise and enforce.
- **Art 29** — the micro/small-enterprise exclusion is scoped to "this Section"
  (online platforms allowing consumers to conclude distance contracts with
  traders, Chapter III). It does **not** reach the Chapter II contact duties
  (Arts 11–13), which bind providers of every size.

## 3. What "register with the Digital Services Coordinator" means here

There is **no general DSC registration regime for small platforms**. The
registration-style obligations are the VLOP/VLOSE notification duties (Art 33
et seq.), which require ≥45M average monthly recipients — not applicable.

For FoodShare the operative chain is:

1. If the DSA is treated as applying (Art 2(1) — EU recipients use the service),
2. Art 13 requires an EU **legal representative** (written mandate, in a Member
   State where the service is offered), and
3. that representative's Member State is the DSC with competence (Art 56(6)) —
   "the member-state coordinator" falls out of the representative choice; there
   is no separate registration portal for a platform of this size.

The UK angle: the UK is not a Member State. There is no UK "Digital Services
Coordinator"; the UK regulator is Ofcom under the Online Safety Act — tracked
separately on the board (UK-OSA card).

## 4. Operator decision (gate)

Appointing an Art 13 representative is a legal act with a cost (representative
service fees) and a Member-State choice that fixes the competent DSC. It is not
executable by an agent and was not done by this card. The `/contact` page is
delivered regardless — it satisfies the Art 11/12 contact shape under any
outcome, and serves UK users and the Ofcom context today.

Release condition for this gate: operator decision on (a) whether to treat the
DSA as applicable, (b) representative vendor + Member State. Until then the
contact page is the estate's single point of contact, and no registration
claim is made anywhere on the served site.

## 5. Security review of the new surface (cybersecurity seat)

- **No new write surface**: static page; the structured paths (report/appeal/
  feedback) carry the writes with their existing controls (rate limit, honeypot,
  schema bounds — appeals handler `api-v1-appeals`).
- **Input/validation**: none — no form fields, no server actions, no query
  construction. Nothing to inject.
- **Secrets**: none introduced; no env reads in the page.
- **Public-surface telemetry (check order #8)**: the page publishes no
  operational state, counts, or trigger conditions — user-facing text only.
- **Email exposure**: `contact@foodshare.club` is published by mandate (the DSA
  contact shape requires a published electronic channel); harvesting/spam is
  the accepted cost of publication. The address is the platform's existing
  `EMAIL_FROM` identity (`src/lib/email/send.ts`); operator to confirm the
  mailbox is monitored and routed — that confirmation is part of making the
  page a _single_ point of contact rather than a third mailbox alongside
  `support@`/`hello@` (consolidation is an infra change, out of this card).
- **Localization integrity**: values pass the catalogue script-purity ratchet;
  the legal name stays in JSX (catalog values in non-Latin locales cannot carry
  the un-allowlisted token "Club" without tripping `check:catalogue`).

## 6. Verification (this card's run)

- `bun run translations:check` — rc=0, all 21 locales within budget (+14 keys
  translated everywhere, budgets untouched).
- `bun run check:catalogue` — rc=0, no namespace over baseline.
- `bun run check:locale-coverage` — baseline rewritten per the gate's own
  instruction (two-way ratchet; fr/nl share rose by exactly the two legitimate
  cognates "Contact"×2 — correct copy, not corrupted to satisfy the metric).
- `bun run type-check`, `bun run lint` — rc=0.
- `bun test --ci --isolate src/__tests__/i18n` — 162 pass / 0 fail.
- `bun run check:i18n-text` — the new page's single hardcoded string (the legal
  name line, footer precedent) is baselined at count 1; the gate's remaining
  failures (delete-account 12, AppealForm 1, SacramentoDonationCard 2,
  product/[id]/error.tsx attribute 1) are **pre-existing committed debt**, not
  introduced here, and were deliberately not absorbed into the baseline.
