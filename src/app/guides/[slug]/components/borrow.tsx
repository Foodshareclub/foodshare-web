export function BorrowGuide() {
  return (
    <>
      <p className="text-muted-foreground mb-6">
        Lend and borrow household things instead of buying — at your own risk.
      </p>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">General</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>
            No FoodShare insurance — lend low-value, non-sentimental items; you may request a cash deposit and restrict
            to 4★+ / 5+ shares / 2km.
          </li>
          <li>Tap “+” → Borrow to list; agree loan period, return date, and deposit in chat before handover.</li>
          <li>Remove online accounts from devices before lending.</li>
        </ul>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Lender</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>Set restrictions when listing; only lend to people you’re comfortable with (rating/profile).</li>
          <li>
            Agree return via chat; if no return, contact us → if deleted/unresponsive, report theft to police (we
            assist).
          </li>
          <li>Returned damaged? Request borrower fix/replace at their cost. Check items are safe.</li>
        </ul>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Borrower</h2>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>Borrow via Borrow tab; if “don’t meet requirements”, lender restricted to 4★/5 shares/2km.</li>
          <li>
            Deposits are private cash agreements — FoodShare not liable. Confirm amount in chat. Disputes → “need more
            help”.
          </li>
          <li>
            Photo on receipt, check safety, read manual (
            <a
              href="https://www.makeuseof.com/find-instruction-manuals-free-online/"
              className="underline"
              target="_blank"
              rel="noreferrer noopener"
            >
              manuals
            </a>
            ). All use at borrower risk.
          </li>
        </ul>
      </section>
    </>
  );
}
