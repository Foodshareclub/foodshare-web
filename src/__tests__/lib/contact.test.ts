import { describe, expect, test } from "bun:test";
import { CONTACT_EMAIL, CONTACT_LANGUAGES, CONTACT_MAILTO, CONTACT_RESPONSE_BUSINESS_DAYS } from "@/lib/contact";
import { locales } from "@/i18n/config";

describe("public contact source of truth", () => {
  test("publishes exactly one channel", () => {
    expect(CONTACT_EMAIL).toBe("contact@foodshare.club");
    expect(CONTACT_MAILTO).toBe("mailto:contact@foodshare.club");
  });

  test("states an operational response aim, not a legal deadline", () => {
    expect(CONTACT_RESPONSE_BUSINESS_DAYS).toBe(5);
  });

  test("offers the point of contact in every shipped locale, English first", () => {
    expect(CONTACT_LANGUAGES).toEqual(locales);
    expect(CONTACT_LANGUAGES[0]).toBe("en");
    expect(CONTACT_LANGUAGES).toHaveLength(21);
  });
});
