/**
 * Disposable-email denylist tests (T&S playbook P0, OWASP OAT-019).
 *
 * Two surfaces:
 * - checker behavior: blocks known disposable domains and their subdomains,
 *   allows legitimate providers, normalizes case/whitespace/trailing dots.
 * - TS<->SQL parity: the auth.users trigger migration embeds the same list;
 *   the two enforcement layers must not drift.
 */

import { assert, assertEquals } from "@std/assert";
import {
  DISPOSABLE_EMAIL_DOMAINS,
  emailDomain,
  isDisposableEmailDomain,
} from "../_shared/disposable-email.ts";

const MIGRATION = new URL(
  "../../migrations/20261214120000_block_disposable_signup_domains.sql",
  import.meta.url,
);

Deno.test("blocks every denylisted domain", () => {
  for (const domain of DISPOSABLE_EMAIL_DOMAINS) {
    assertEquals(isDisposableEmailDomain(`user@${domain}`), true, domain);
  }
});

Deno.test("blocks subdomains of denylisted domains", () => {
  assertEquals(isDisposableEmailDomain("user@inbox.mailinator.com"), true);
  assertEquals(isDisposableEmailDomain("user@deep.sub.guerrillamail.com"), true);
  // A domain that merely CONTAINS a listed name is not a subdomain.
  assertEquals(isDisposableEmailDomain("user@notmailinator.com"), false);
  assertEquals(isDisposableEmailDomain("user@mailinator.com.evil.test"), false);
});

Deno.test("allows legitimate providers", () => {
  const legit = [
    "user@gmail.com",
    "user@outlook.com",
    "user@yahoo.com",
    "user@icloud.com",
    "user@proton.me",
    "user@foodshare.club",
    "user@mail.example.org",
  ];
  for (const email of legit) {
    assertEquals(isDisposableEmailDomain(email), false, email);
  }
});

Deno.test("normalizes case, surrounding whitespace, and trailing dots", () => {
  assertEquals(isDisposableEmailDomain("  User@Mailinator.COM. "), true);
  assertEquals(isDisposableEmailDomain("USER@YOPMAIL.FR"), true);
});

Deno.test("handles the last-@ rule and empty domain parts", () => {
  assertEquals(isDisposableEmailDomain("a@@mailinator.com"), true);
  assertEquals(isDisposableEmailDomain("user@"), false);
  assertEquals(isDisposableEmailDomain("no-at-sign"), false);
  assertEquals(isDisposableEmailDomain(""), false);
});

Deno.test("emailDomain extracts the normalized domain", () => {
  assertEquals(emailDomain("  Alice@Mailinator.com. "), "mailinator.com");
  assertEquals(emailDomain("no-at"), null);
  assertEquals(emailDomain("user@"), null);
});

Deno.test("list hygiene: lowercase, bare domains, no duplicates", () => {
  const set = new Set(DISPOSABLE_EMAIL_DOMAINS);
  assertEquals(set.size, DISPOSABLE_EMAIL_DOMAINS.length);
  for (const d of DISPOSABLE_EMAIL_DOMAINS) {
    assert(d === d.toLowerCase(), d);
    assert(!d.startsWith("."), d);
    assert(!d.includes("@"), d);
    assert(!d.includes("*"), d);
  }
});

Deno.test("parity: migration ARRAY matches the TS list exactly", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  const arrayMatch = sql.match(/blocked_domains text\[\] := ARRAY\[(.*?)\]/s);
  assert(arrayMatch !== null, "blocked_domains ARRAY not found in migration");
  const entries = [...arrayMatch![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assertEquals(entries.length, DISPOSABLE_EMAIL_DOMAINS.length);
  assertEquals(new Set(entries), new Set(DISPOSABLE_EMAIL_DOMAINS));
});
