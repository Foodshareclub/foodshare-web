"use client";

import { CONSENT_SETTINGS_EVENT } from "@/lib/consent/consent";
import { useTranslations } from "next-intl";

/**
 * Footer entry point for revisiting cookie choices (card t_1d8ea7b9).
 *
 * Fires the settings event the ConsentBanner listens for, so the banner
 * re-opens (with the withdraw option) without a page navigation.
 */
export function CookieSettingsLink() {
  const t = useTranslations("CookieConsent");
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent(CONSENT_SETTINGS_EVENT))}
      className="hover:underline hover:text-foreground transition-colors cursor-pointer"
    >
      {t("footer.settings")}
    </button>
  );
}
