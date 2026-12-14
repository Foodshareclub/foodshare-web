/**
 * Signup honeypot — the bot trap from the T&S playbook P0 (OWASP OAT-019).
 *
 * The signup forms render one extra text input that no human can see, reach by
 * keyboard, or sensibly autofill into: it is positioned off-screen, kept out of
 * the tab order, and hidden from assistive tech. A naive form-filling bot fills
 * every field it finds, so a value in this field means a machine, not a person —
 * and the `signUp` server action rejects the submission before it creates an
 * account.
 *
 * The field name is deliberately mundane: it is the kind of field a bot's
 * heuristics look for, and a name that announced itself would only teach bots
 * to skip it. Enforcement lives server-side in the action — a client-side
 * check is a suggestion, this is the rule.
 */

/** The form field name. Also the key `useAuth().register()` forwards. */
export const SIGNUP_HONEYPOT_FIELD = "website";

/**
 * True when the honeypot carries a value.
 *
 * Whitespace-only counts as filled: a filler that types spaces is still a
 * filler, so no trimming happens — any non-empty value is a hit. An absent
 * field (a direct action call, an old client) is not filled: the trap catches
 * bots that fill forms; bots that skip them are the velocity checks' problem,
 * not this one's.
 */
export function isSignupHoneypotFilled(formData: FormData): boolean {
  const value = formData.get(SIGNUP_HONEYPOT_FIELD);
  return typeof value === "string" && value.length > 0;
}
