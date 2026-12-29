import Link from "next/link";

export function SafeSharingGuide() {
  return (
    <>
      <p className="text-muted-foreground mb-6">Community trust — practical steps.</p>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Choose who you share with</h2>
        <p className="text-foreground/80 mb-3">
          Check the requester’s profile (tap photo), message tone, pickup time, and rating (3+ ratings). Politely
          decline others so they’re not left waiting.
        </p>
        <h2 className="text-xl font-semibold mb-4">Check the item</h2>
        <p className="text-foreground/80 mb-3">
          Look at photo + description. Everything on FoodShare is free. Beware stock photos or too-good-to-be-true
          non-food listings.
        </p>
        <h2 className="text-xl font-semibold mb-4">Check rating & profile</h2>
        <p className="text-foreground/80 mb-3">
          Rating appears after 3+ shares. Read “About” for likes/dislikes. Phone verification is required at signup.
        </p>
        <h2 className="text-xl font-semibold mb-4">Assess communication</h2>
        <p className="text-foreground/80 mb-3">
          Friendly, polite, and responsive = good sign. One of our guidelines is “Courtesy rules”.
        </p>
        <h2 className="text-xl font-semibold mb-4">Meet in a safe place</h2>
        <p className="text-foreground/80 mb-3">
          Doorstep is common, but you can set a public pickup. For doorstep leaves, use a safe space outside. Verify
          area/time you’re comfortable with.
        </p>
      </section>
      <section className="p-4 bg-muted/50 rounded-lg">
        <p className="text-sm text-muted-foreground">
          Payments: FoodShare is free. For Borrow deposits, see{" "}
          <Link href="/guides/borrow" className="text-primary hover:underline">
            Borrow
          </Link>{" "}
          — private cash-deposit agreement at your own risk.
        </p>
      </section>
    </>
  );
}
