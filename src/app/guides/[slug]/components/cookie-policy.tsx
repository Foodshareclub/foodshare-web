import Link from "next/link";

export function CookiePolicyGuide() {
  return (
    <>
      <p className="text-muted-foreground mb-6">FOODSHARE CLUB LIMITED UK 14023669.</p>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">What are cookies?</h2>
        <p className="text-foreground/80 mb-3">
          Small text files your browser stores to make the site work, remember preferences (language/region), count
          visitors, and — with consent — show relevant ads. We share limited targeting data with advertisers/analytics.
        </p>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>
            <strong>Strictly necessary</strong> — login, secure area.
          </li>
          <li>
            <strong>Functionality</strong> — remember you, personalise.
          </li>
          <li>
            <strong>Analysis</strong> — pages visited, errors, improvements.
          </li>
          <li>
            <strong>Marketing/targeting</strong> — relevant ads, frequency capping.
          </li>
        </ul>
      </section>
      <section className="mb-8">
        <h2 className="text-xl font-semibold mb-4">Manage or opt out</h2>
        <p className="text-foreground/80 mb-3">
          Delete/refuse via browser settings (Options/Tools/Preferences). Some features may break.
        </p>
        <ul className="list-disc list-inside ms-4 space-y-2 text-foreground/80">
          <li>
            <a
              href="https://support.google.com/chrome/answer/95647?hl=en"
              className="underline"
              target="_blank"
              rel="noreferrer noopener"
            >
              Chrome
            </a>{" "}
            ·{" "}
            <a
              href="https://support.apple.com/guide/safari/manage-cookies-sfri11471/mac"
              className="underline"
              target="_blank"
              rel="noreferrer noopener"
            >
              Safari
            </a>{" "}
            ·{" "}
            <a
              href="https://support.mozilla.org/en-US/kb/cookies-information-websites-store-on-your-computer"
              className="underline"
              target="_blank"
              rel="noreferrer noopener"
            >
              Firefox
            </a>{" "}
            ·{" "}
            <a
              href="https://help.opera.com/en/latest/web-preferences/#cookies"
              className="underline"
              target="_blank"
              rel="noreferrer noopener"
            >
              Opera
            </a>{" "}
            ·{" "}
            <a
              href="https://support.microsoft.com/en-US/gp/cookies"
              className="underline"
              target="_blank"
              rel="noreferrer noopener"
            >
              IE
            </a>
          </li>
        </ul>
        <p className="text-foreground/80 mt-3">
          Questions? Use{" "}
          <Link href="/feedback" className="text-primary hover:underline">
            feedback form
          </Link>{" "}
          — see also{" "}
          <Link href="/privacy" className="text-primary hover:underline">
            Privacy
          </Link>{" "}
          &{" "}
          <Link href="/terms" className="text-primary hover:underline">
            Terms
          </Link>
          . © 2021 FOODSHARE CLUB LIMITED.
        </p>
      </section>
    </>
  );
}
