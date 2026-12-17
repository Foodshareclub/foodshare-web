# FoodShare Food Safety SOP — Donors, Recipients & Volunteers

**Status:** Operational standard operating procedure. Complements the published
user guides ([Food Safety](/guides/food-safety), [What Can I Share?](/guides/what-can-i-share),
[Expiry Dates Explained](/guides/expiry-dates), [Safe Sharing](/guides/safe-sharing)) and
[Terms § Food Safety](/terms). Where this SOP and a guide differ, the guide is the
public-facing promise and this SOP is the internal procedure that delivers it.

**Basis:** HACCP-aligned Food Safety Management System (FSMS) with Food Standards
Agency input, as referenced in the published Food Safety guide. Volunteers and
coordinators are trained against [`VOLUNTEER_TRAINING_MODULE.md`](./VOLUNTEER_TRAINING_MODULE.md).

---

## 1. Scope & roles

| Role | Responsibility |
|------|----------------|
| **Donor** | Prepares/packaging, labels, declares allergens & temperatures, hands off safely. |
| **Recipient** | Inspects on collection, asks the four questions, accepts or declines. |
| **Volunteer** | Handles, transports, stores, and cleans; keeps the temperature/time log. |
| **Coordinator / org** | Approves listings, runs recalls/broadcasts, maintains records. |

FoodShare is a **food rescue** network, not a caterer. The governing question at every
step is the one in the published guide: *"is it good enough for you?"* If anyone believes
food is unsafe, **it is not shared** — no listing, no collection, no consumption.

---

## 2. Donor SOP (business & domestic)

1. **Eligibility.** Only food listed as shareable in [What Can I Share?](/guides/what-can-i-share).
   Unlabelled bakery must be collected within 24h; ambient "best before" may be shared beyond
   the date on quality grounds; chilled "best before" within 24h. **Use By = safety — never
   shared past the date.**
2. **Packaging & labelling.** Packaged food fully labelled (ingredients, allergens, use-by where
   present). Prepared/mixed dishes carry a `prepared-at` time and a `storage-instruction`
   ("keep chilled", "ambient", etc.) — these are listing fields, not free text.
3. **Allergen declaration.** Declare the nine major allergens present
   (milk, egg, fish, shellfish, tree nut, wheat, peanut, soy, sesame) via the listing's
   allergen field. If cross-contact is possible but ingredients are unknown, set
   `may_contain` / `ingredients_uncertain` rather than guessing — an honest "uncertain" is
   safer and is displayed prominently.
4. **Temperature.** Chilled/frozen items stay chilled/frozen to handoff. Hot-held food is not
   shared unless it can be kept out of the temperature danger zone end to end.
5. **Handoff.** Donor and recipient/volunteer confirm the item, its label, and its storage
   need at the point of handoff. Disputes or safety doubts → flag the listing (see §6).

---

## 3. Recipient SOP (collection)

Ask the four questions from the published guide, every collection:

1. **What are the ingredients?**
2. **When was it opened/prepared, and how has it been stored?**
3. **Which allergens are present?** (check the listing's declared allergens)
4. **Is it within its Use By date?** (Best Before is quality — may be shared; Use By is safety — may not.)

Then **inspect on collection**: seal integrity, appearance, smell, temperature. **Do not
collect or eat if you are worried it is unsafe** — decline and flag it. This is a protected
act, not a accusation (see §6, Good Samaritan).

---

## 4. Volunteer handling SOP

1. **Personal hygiene.** Wash hands; no handling of open food when ill. Clean surfaces and
   utensils before and after contact.
2. **Transport.** Chilled items transported chilled; frozen kept frozen; raw/allergenic items
   separated to avoid cross-contact in transit.
3. **Temperature/time log.** Prepared foods that need it carry a temperature/time log
   requirement (see the temperature-log guideline). Record collection and handoff times.
4. **Storage.** Store to the listed `storage-instruction`; keep the cold chain unbroken;
   first-in-first-out.
5. **Cross-contact.** Separate allergenic items; clean between uses; never repackage a recalled
   or declined item back into stock.

---

## 5. Expiry, use-by & lifecycle

- **Use By** = safety. Do **not** share or collect past the date. Expiry-aware listing
  lifecycle auto-expires or prompts at use-by so stale listings do not linger.
- **Best Before** = quality. Ambient may be shared beyond date on quality; chilled within 24h.
- The listing carries `use-by` / `prepared-at` / `storage-instruction` as structured fields so
  the lifecycle and the recipient's questions are driven by data, not memory.

---

## 6. Unsafe food, recalls & Good Samaritan

- **Flagging.** Any concern is reported via the flag on a listing or in chat. Safety reports
  are **prioritised** in moderation (fast-path takedown) — see the unsafe-food takedown playbook.
- **Recall / broadcast.** Organisations can issue a recall/broadcast for an unsafe batch;
  affected listings are pulled and donors/recipients notified.
- **Good Samaritan.** Raising a safety concern, or declining food you believe is unsafe, is a
  **protected, non-penalised act**. "Not unsafe at time of sharing" attestations exist so that
  good-faith donors are not punished for a later-discovered issue. Never penalise a reporter in
  good faith; never pressure a recipient to accept food they have declined.

---

## 7. Records & acknowledgement

- Listings carry structured food-safety fields (allergens, may-contain, ingredients-uncertain,
  use-by, prepared-at, storage-instruction) — these are the record of what was declared.
- Volunteers/coordinators complete the training module and their acknowledgement is tracked
  against their account (see the training module and the onboarding acknowledgement follow-up).
- Temperature/time logs are retained for prepared foods that require them.

---

## 8. Alignment

This SOP is written against, and does not contradict, the published donation/sharing
guidelines: the Food Safety, What Can I Share?, Expiry Dates, and Safe Sharing guides, and
Terms § Food Safety. Any change to a public promise is made in the guide first, then mirrored
here so the internal procedure never drifts behind the public commitment.