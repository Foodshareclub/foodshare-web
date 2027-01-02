import Link from "next/link";

export function WhatCanIShareGuide() {
  return (
    <>
      <p className="text-muted-foreground mb-6">Anything edible you’d eat yourself — plus household essentials.</p>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Food you can share</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>Loose, raw, cooked, opened or unopened — if you’d eat it, it’s okay.</li>
          <li>
            Past “Best Before” is allowed (quality date, see{" "}
            <Link href="/guides/expiry-dates" className="text-primary hover:underline">
              expiry guide
            </Link>
            ).
          </li>
          <li>Alcohol: ensure recipient is legal drinking age in your country.</li>
          <li>Baby formula: only share surplus with informed parents who already use it (not advertised).</li>
        </ul>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Non-food you can share</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>Kitchen knives: legal knives only, list “18+”, verify age (FoodShare is 18+).</li>
          <li>OTC meds/vitamins within use-by, max store-quantity per person; no prescription meds (see below).</li>
          <li>Pet food as non-food; used cosmetics within use-by.</li>
        </ul>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">What you cannot share</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>Food past its “Use By” (safety date — illegal to share).</li>
          <li>
            Prescription/pharmacy-only meds, fake/counterfeit goods, coupons/vouchers, animals/live pets, controlled
            substances, weapons/fireworks/solvents, digital content, prescription glasses.
          </li>
          <li>Violent/sexually explicit content (condoms/sex toys/art okay).</li>
        </ul>
      </section>
    </>
  );
}
