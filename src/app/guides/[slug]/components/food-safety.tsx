import Link from "next/link";

export function FoodSafetyGuide() {
  return (
    <>
      <p className="text-muted-foreground mb-6">
        Last updated: September 2026 — migrated from legacy docs, modernized for current FoodShare.
      </p>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Domestic kitchen — “is it good enough for you?”</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>Only share food you would eat yourself. If you believe it’s unsafe, don’t share it.</li>
          <li>If requesting: ask about ingredients, when opened and how stored, allergens present.</li>
          <li>Don’t collect or eat if you’re worried it’s unsafe.</li>
          <li>
            See{" "}
            <Link href="/terms" className="text-primary hover:underline">
              Terms
            </Link>{" "}
            § Food Safety.
          </li>
        </ul>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Business donations & Food Waste Heroes</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>
            Volunteers are trained in a Food Safety Management System (FSMS, HACCP-based, Food Standards Agency input).
          </li>
          <li>Packaged food should be fully labelled; unlabelled bakery within 24h of collection.</li>
          <li>Ambient “best before” can be shared beyond date on quality; chilled “best before” within 24h.</li>
          <li>Report concerns via the flag on a listing or in chat.</li>
        </ul>
      </section>
      <section className="mb-8 p-4 bg-amber-50 dark:bg-amber-950/30 rounded-lg border border-amber-200 dark:border-amber-900">
        <p className="text-sm text-amber-900 dark:text-amber-100">
          <strong>Use By vs Best Before:</strong> see{" "}
          <Link href="/guides/expiry-dates" className="underline">
            Expiry Dates Explained
          </Link>{" "}
          — Use By = safety (do not share past), Best Before = quality (can share).
        </p>
      </section>
    </>
  );
}
