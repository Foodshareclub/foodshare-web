/**
 * Single source of truth for FoodShare's public contact channel.
 *
 * One electronic point of contact for users and for authorities alike
 * (Digital Services Act Arts. 11 and 12). Every surface that displays or
 * defaults to the public address imports from here — no literal address
 * in components or email defaults — so the published channel can only
 * ever be one address.
 */

import { locales, type Locale } from "@/i18n/config";

/** The one public electronic contact address. */
export const CONTACT_EMAIL = "contact@foodshare.club" as const;

/** `mailto:` URI for {@link CONTACT_EMAIL}. */
export const CONTACT_MAILTO = `mailto:${CONTACT_EMAIL}` as const;

/**
 * Operational response expectation, in business days. This is an aim,
 * not a legal deadline: Arts. 11–12 set no fixed SLA.
 */
export const CONTACT_RESPONSE_BUSINESS_DAYS = 5 as const;

/**
 * Languages the point of contact is offered in: every shipped locale,
 * English first. Derived from the locale list so a new locale is
 * covered automatically.
 */
export const CONTACT_LANGUAGES: readonly Locale[] = locales;
