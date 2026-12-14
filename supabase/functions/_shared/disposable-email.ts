/**
 * Disposable-email domain denylist.
 *
 * T&S playbook P0 (OWASP OAT-019, account-creation risk): a disposable inbox
 * lets one actor register unlimited accounts, which is the cheapest way to
 * run a registration wave. Disposable domains are rejected before any account
 * is created.
 *
 * Enforcement is two-layered and both layers must stay in sync:
 *
 * 1. This module — the edge layer. Callers on account-creation paths (Apple
 *    sign-in in api-v1-auth) fail fast with a clear, typed error.
 * 2. A BEFORE INSERT trigger on `auth.users` (migration
 *    `20261214120000_block_disposable_signup_domains.sql`) — the database
 *    boundary that GoTrue `/auth/v1/signup` (web, iOS, Android) and every
 *    `admin.createUser` path passes through. The trigger embeds the same list
 *    as an inline ARRAY.
 *
 * `__tests__/disposable-email.test.ts` enforces TS<->SQL parity, so the two
 * copies cannot drift silently.
 *
 * Refresh (playbook: weekly): add a domain to `DISPOSABLE_EMAIL_DOMAINS`
 * below AND to the ARRAY in the migration, in the same commit. Keep the list
 * conservative — every entry is a hard signup block. Well-known disposable
 * providers only; never a legitimate provider. Parent-domain matching means
 * subdomains of an entry are covered without listing them; sibling TLDs of
 * the same provider need their own entry.
 */

export const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "10minutenemail.com",
  "10minutename.com",
  "disposablemail.com",
  "dispostable.com",
  "emailondeck.com",
  "fakeinbox.com",
  "getnada.com",
  "guerrillamail.biz",
  "guerrillamail.co.uk",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamail.us",
  "maildrop.cc",
  "mailnesia.com",
  "mailexpire.com",
  "mailinator.com",
  "mailinator.net",
  "mailinator.org",
  "mintemail.com",
  "sharklasers.com",
  "sneakmail.net",
  "spamgourmet.com",
  "temp-mail.org",
  "tempinbox.com",
  "tempinbox.net",
  "tempmail.org",
  "tempmailaddress.com",
  "tempmailo.com",
  "throwaway.email",
  "throwawaymail.com",
  "trashmail.com",
  "yopmail.com",
  "yopmail.fr",
];

/**
 * Lowercased, trimmed domain part of an email address — everything after the
 * last `@`, trailing dots stripped. Returns null when there is no `@` or no
 * domain part: a malformed address is rejected by the email schemas upstream;
 * this module only answers the domain question and never adds a new failure
 * mode of its own.
 */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
  return domain.length > 0 ? domain : null;
}

/**
 * True when the email's domain is on the denylist, or is a subdomain of a
 * denylisted domain (`inbox.mailinator.com` is blocked by the
 * `mailinator.com` entry). Case-insensitive.
 */
export function isDisposableEmailDomain(email: string): boolean {
  const domain = emailDomain(email);
  if (domain === null) return false;
  return DISPOSABLE_EMAIL_DOMAINS.some(
    (d) => domain === d || domain.endsWith("." + d),
  );
}
