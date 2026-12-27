"use client";

import { Button } from "@/components/ui/button";
import {
  CONSENT_SETTINGS_EVENT,
  hasDecided,
  recordConsent,
  subscribeConsent,
  withdrawConsent,
} from "@/lib/consent/consent";
import { useTranslations } from "next-intl";
import { Cookie } from "lucide-react";
import type { FC } from "react";
import { useEffect, useState } from "react";

/**
 * Cookie consent banner (card t_1d8ea7b9).
 *
 * Shown until a decision exists. "Accept all" grants analytics +
 * marketing; "Essential only" records the rejection. Both writes go to
 * the backend ledger (receipt id returned) and are mirrored locally so
 * gating is synchronous on the next load. The footer's cookie-settings
 * link re-opens this banner via CONSENT_SETTINGS_EVENT, and a recorded
 * decision can be withdrawn from here (withdrawal clears analytics
 * cookies and stamps the server receipt).
 */
// Re-render retry (no functional change).
export const ConsentBanner: FC = () => {
  const t = useTranslations("CookieConsent");
  const [visible, setVisible] = useState(false);
  const [decided, setDecided] = useState(true); // SSR-safe default: hidden
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDecided(hasDecided());
    setVisible(!hasDecided());
    return subscribeConsent(() => {
      setDecided(hasDecided());
    });
  }, []);

  // Footer "cookie settings" re-opens the banner even after a decision.
  useEffect(() => {
    const reopen = () => setVisible(true);
    window.addEventListener(CONSENT_SETTINGS_EVENT, reopen);
    return () => window.removeEventListener(CONSENT_SETTINGS_EVENT, reopen);
  }, []);

  if (!visible) return null;

  const choose = async (purposes: Record<string, boolean>) => {
    setBusy(true);
    try {
      await recordConsent(purposes);
      setDecided(true);
      setVisible(false);
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    setBusy(true);
    try {
      await withdrawConsent();
      setDecided(false);
      setVisible(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="region" aria-label={t("banner.ariaLabel")} className="fixed inset-x-0 bottom-0 z-50 p-3 sm:p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-3 rounded-2xl border border-border/80 bg-card/95 p-4 shadow-lg backdrop-blur-xl sm:flex-row sm:items-center">
        <Cookie className="size-5 shrink-0 text-brand" aria-hidden="true" />
        <div className="flex-1 space-y-1">
          <p className="text-sm font-semibold text-foreground">{t("banner.title")}</p>
          <p className="text-xs text-muted-foreground">{t("banner.body")}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {decided ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={withdraw}
              className="rounded-full text-xs font-semibold px-4 border border-border/80 hover:bg-muted/60 transition-all cursor-pointer"
            >
              {t("banner.withdraw")}
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => choose({ essential: true, analytics: false, marketing: false })}
                className="rounded-full text-xs font-semibold px-4 border border-border/80 hover:bg-muted/60 transition-all cursor-pointer"
              >
                {t("banner.essentialOnly")}
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => choose({ essential: true, analytics: true, marketing: true })}
                className="rounded-full text-xs font-semibold px-4 transition-all cursor-pointer"
              >
                {t("banner.acceptAll")}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
