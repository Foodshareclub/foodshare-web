export function ExpiryDatesGuide() {
  return (
    <>
      <p className="text-muted-foreground mb-6">
        10% of Europe’s 88M tonnes waste is date-label confusion. Know the difference.
      </p>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">1️⃣ Use By — safety</h2>
        <p className="text-foreground/80 mb-3">
          Fresh/chilled/perishable. Illegal to sell or hand over past Use By on FoodShare. Use “List For” to auto-expire
          at midnight of Use By. Report past-Use-By listings via flag.
        </p>
        <p className="text-sm font-medium text-red-600">Sharing past Use By: ❌ Not allowed</p>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">2️⃣ Best Before — quality</h2>
        <p className="text-foreground/80 mb-3">
          Frozen/dried/canned. Safe beyond date (quality only). Government considered scrapping it — it misleads.
        </p>
        <p className="text-sm font-medium text-green-600">Sharing past Best Before: ✅ Allowed</p>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">3️⃣ Display Until / Sell By — stock control</h2>
        <p className="text-foreground/80">For shop staff only, not legally required — ignore for sharing decisions.</p>
      </section>
      <section className="mb-8 p-4 bg-muted/50 rounded-lg">
        <h3 className="font-medium mb-2">Hero rules (volunteers)</h3>
        <ul className="list-disc list-inside text-sm text-foreground/80 space-y-1">
          <li>Never hand over past Use By; always List For → midnight.</li>
          <li>Ambient best-before beyond date = judgement; chilled best-before & unlabelled bakery within 24h.</li>
          <li>Photo required for safety visibility.</li>
        </ul>
      </section>
      <section className="text-sm text-muted-foreground">
        Sources:{" "}
        <a
          href="https://www.nhs.uk/live-well/eat-well/food-labelling-terms/"
          className="underline"
          target="_blank"
          rel="noreferrer noopener"
        >
          NHS labelling
        </a>{" "}
        ·{" "}
        <a
          href="https://wrap.org.uk/sites/default/files/2020-07/WRAP-surplus-food-redistribution-labelling-guide-May-2020.pdf"
          className="underline"
          target="_blank"
          rel="noreferrer noopener"
        >
          WRAP guide
        </a>
      </section>
    </>
  );
}
